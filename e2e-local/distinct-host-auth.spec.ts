import { chromium, expect, test, type BrowserContext, type Page, type Request } from "@playwright/test";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { distinctAuthEnvironment, distinctAuthSurfaces, withDistinctAuthTls } from "./distinct-host-auth-fixture";
import { allowsDistinctAuthRequest, distinctRoutingSurfaces } from "./distinct-host-auth-renderer.mjs";

type Audience = keyof typeof distinctAuthSurfaces;

const authCookieName = /^sb-[\w-]+-auth-token(?:\.\d+)?$/;
const signedOutCopy: Record<Audience, string> = {
  operator: "Continue to your operator workspace.", owner: "Continue to your owner portal.", resident: "Continue to your resident portal.",
};

async function storedHostSessionCookies(context: BrowserContext, origin: string) {
  const hostname = new URL(origin).hostname;
  // The URL-filtered Playwright cookie list also matches a parent host-only cookie by suffix.
  return (await context.cookies()).filter(({ name, domain }) => authCookieName.test(name) && domain === hostname);
}

async function sessionCookies(context: BrowserContext, origin: string) {
  return (await storedHostSessionCookies(context, origin)).map(({ domain, path, sameSite }) => ({ domain, path, sameSite }));
}

async function sentSessionCookiePairs(request: Request) {
  const header = (await request.allHeaders()).cookie ?? "";
  return header.split(";").map((pair) => pair.trim()).filter((pair) => authCookieName.test(pair.split("=", 1)[0]));
}

async function confirmOnHost(page: Page, audience: Audience, tokenHash: string, origin = distinctAuthSurfaces[audience].origin) {
  const { home } = distinctAuthSurfaces[audience];
  const confirm = new URL("/auth/confirm", origin);
  confirm.search = new URLSearchParams({ type: "magiclink", token_hash: tokenHash, next: home }).toString();
  try {
    const landed = await page.goto(confirm.href);
    if (landed?.status() !== 200 || page.url() !== `${origin}${home}`) {
      throw new Error("Unexpected confirmation destination");
    }
    const callback = await landed.request().redirectedFrom()?.response();
    if (callback?.status() !== 307 || await callback.headerValue("referrer-policy") !== "no-referrer"
      || !(await callback.headerValue("cache-control"))?.includes("no-store")
      || !(await landed.headerValue("cache-control"))?.includes("no-store")) {
      throw new Error("Missing confirmation or private session response");
    }
    const headers = (await callback.headerValues("set-cookie")).filter((header) => authCookieName.test(header.split("=", 1)[0]));
    if (!headers.length || headers.some((header) => /;\s*Domain=/i.test(header))) throw new Error("Missing host-only session cookie");
    return { path: home, callbackStatus: callback.status(), landedStatus: landed.status() };
  } catch {
    // Playwright navigation errors and response headers may include the one-time URL or cookie.
    throw new Error(`The local ${audience} confirmation did not produce a clean same-host session.`);
  }
}

async function verifyScopedSurface(page: Page, audience: Audience, origin = distinctAuthSurfaces[audience].origin) {
  if (audience === "operator") {
    await expect(page.getByRole("heading", { name: "Command center", exact: true })).toBeVisible();
    await expect(page.getByText("Connect Supabase to activate this workspace", { exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "Properties", exact: true }).filter({ visible: true }).first().click();
    await expect(page).toHaveURL(`${origin}/app/properties`);
    await expect(page.getByText("E2E Harbor Court", { exact: true }).filter({ visible: true }).first()).toBeVisible();
    return "/app/properties";
  }
  if (audience === "owner") {
    await expect(page.getByRole("heading", { name: "Owner overview", exact: true })).toBeVisible();
    await expect(page.getByText("Owner portal preview", { exact: true })).toHaveCount(0);
    await page.getByRole("link", { name: "View statement history", exact: true }).click();
    await expect(page).toHaveURL(`${origin}/owner/statements`);
    await expect(page.getByRole("list", { name: "Finalized owner statements" }).getByRole("link", { name: /E2E Harbor Court/ }).first()).toBeVisible();
    return "/owner/statements";
  }
  await expect(page.getByRole("heading", { name: /Welcome home/i })).toBeVisible();
  await expect(page.getByText(/Unit E2E-101/i)).toBeVisible();
  await expect(page.getByText("Resident preview", { exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Condition inspections", exact: true }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(`${origin}/home/inspections`);
  return "/home/inspections";
}

async function verifiedAuthLink(auth: SupabaseClient["auth"], audience: Audience) {
  const email = process.env[distinctAuthSurfaces[audience].emailVariable]!;
  // Mint the trusted one-time credential locally without dispatching email.
  const { data, error } = await auth.admin.generateLink({ type: "magiclink", email });
  const hash = data?.properties?.hashed_token;
  if (error || !hash || data.user?.email !== email || !data.user.email_confirmed_at) {
    throw new Error(`Could not mint a credential for the confirmed local ${audience} fixture.`);
  }
  return hash;
}

async function verifyConfiguredPublicHosts(page: Page) {
  const { marketing, www, rentals, unknown, vendor, reservedCommunity } = distinctRoutingSurfaces;
  const redirected: { from: string; to: string; status: number }[] = [];
  const denied: { url: string; status: number }[] = [];
  async function redirect(from: string, to: string, status: number) {
    const landed = await page.goto(from);
    expect(landed?.status()).toBe(200);
    await expect(page).toHaveURL(to);
    const prior = await landed?.request().redirectedFrom()?.response();
    expect(prior?.status()).toBe(status);
    expect(await prior?.headerValue("set-cookie")).toBeNull();
    expect(new URL((await prior?.headerValue("location"))!, from).href).toBe(to);
    redirected.push({ from, to, status });
  }
  expect((await page.goto(`${marketing}/`))?.status()).toBe(200);
  await expect(page.getByRole("heading", { name: /Rental operations, finally connected/ })).toBeVisible();
  await redirect(`${www}/pricing?lang=es-MX`, `${marketing}/pricing?lang=es-MX`, 308);
  await redirect(`${rentals}/?country=CA`, `${rentals}/search?country=CA`, 307);
  await expect(page.getByRole("heading", { name: /Find a rental/ })).toBeVisible();
  await expect(page.getByLabel("Country", { exact: true })).toHaveValue("CA");
  await redirect(`${marketing}/search?country=CA`, `${rentals}/search?country=CA`, 307);
  await redirect(`${distinctAuthSurfaces.operator.origin}/pricing?lang=es-MX`, `${marketing}/pricing?lang=es-MX`, 307);

  for (const url of [
    `${unknown}/`, `${vendor}/`, `${reservedCommunity}/`,
    `${distinctAuthSurfaces.owner.origin}/settings/billing`,
    `${distinctAuthSurfaces.operator.origin}/api/v1/enterprise-assessments`,
    `${marketing}/api/v1/rental-applications/status`,
  ]) {
    const response = await page.goto(url);
    expect(response?.status()).toBe(404);
    expect(await response?.headerValue("cache-control")).toBe("private, no-store");
    expect(await response?.headerValue("set-cookie")).toBeNull();
    expect(await response?.text()).toBe("Not Found");
    denied.push({ url, status: 404 });
  }
  return { marketingHomeStatus: 200, rentalCountry: "CA", redirected, denied };
}

for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
  test(`configured local Auth keeps operator, owner and Living sessions separate at ${viewport.width}px`, async ({}, testInfo) => {
    const config = distinctAuthEnvironment();
    expect((await readFile(".next/BUILD_ID", "utf8")).trim()).toBe(config.buildId);
    const admin = createClient(config.api, config.secret, { auth: { persistSession: false, autoRefreshToken: false } });

    await withDistinctAuthTls(async (args) => {
      const executable = process.env.PLAYWRIGHT_CHROMIUM_PATH;
      const browser = await chromium.launch({ args, executablePath: executable && existsSync(executable) ? executable : undefined });
      try {
        // All audiences use one jar. Each unvisited sibling must still lack a session while
        // prior authorized hosts have theirs. New viewports receive a fresh jar and links.
        const context = await browser.newContext({ viewport, serviceWorkers: "block" });
        await context.route("**/*", (route) => allowsDistinctAuthRequest(new URL(route.request().url()).origin, route.request().method())
          ? route.continue() : route.abort());
        const page = await context.newPage();
        const publicRouting = await verifyConfiguredPublicHosts(page);
        const evidence = [];
        for (const audience of ["operator", "owner", "resident"] as const) {
          const { origin, home, chrome } = distinctAuthSurfaces[audience];
          const signedOut = await page.goto(`${origin}${home}`);
          expect(signedOut?.status()).toBe(200);
          expect(new URL(page.url()).origin).toBe(origin);
          expect(new URL(page.url()).pathname).toBe("/login");
          expect(new URL(page.url()).searchParams.get("next")).toBe(home);
          expect(await sessionCookies(context, origin)).toHaveLength(0);
          await expect(page.getByText(signedOutCopy[audience], { exact: true })).toBeVisible();

          const hash = await verifiedAuthLink(admin.auth, audience);
          const confirmed = await confirmOnHost(page, audience, hash);
          const cookies = await sessionCookies(context, origin);
          expect(cookies.length).toBeGreaterThan(0);
          expect(cookies.every(({ domain, path, sameSite }) => domain === new URL(origin).hostname && path === "/" && sameSite === "Lax")).toBe(true);
          await expect(page.locator("html")).toHaveAttribute("data-crecy-surface", chrome);
          const scopedDestination = await verifyScopedSurface(page, audience);
          evidence.push({ audience, origin, signedOut: true, ...confirmed, scopedDestination, hostOnlySession: true, cookieChunks: cookies.length });
        }
        const community = distinctRoutingSurfaces.community;
        const priorResidentCookies = await sessionCookies(context, distinctAuthSurfaces.resident.origin);
        expect(await sessionCookies(context, community)).toHaveLength(0);
        const communityLogin = await page.goto(`${community}/home`);
        expect(communityLogin?.status()).toBe(200);
        const firstCommunityRequest = communityLogin?.request().redirectedFrom();
        if (!firstCommunityRequest) throw new Error("The community's protected page did not redirect to sign-in.");
        expect(firstCommunityRequest.url()).toBe(`${community}/home`);
        expect((await sentSessionCookiePairs(firstCommunityRequest)).length).toBe(0);
        const communitySignIn = new URL(page.url());
        expect(communitySignIn.origin).toBe(community);
        expect(communitySignIn.pathname).toBe("/login");
        expect(communitySignIn.searchParams.get("next")).toBe("/home");
        expect(await sessionCookies(context, community)).toHaveLength(0);
        await expect(page.getByText(signedOutCopy.resident, { exact: true })).toBeVisible();
        const communityConfirmation = await confirmOnHost(page, "resident", await verifiedAuthLink(admin.auth, "resident"), community);
        const communityCookies = await sessionCookies(context, community);
        expect(communityCookies.length).toBeGreaterThan(0);
        expect(communityCookies.every(({ domain, path, sameSite }) =>
          domain === new URL(community).hostname && path === "/" && sameSite === "Lax")).toBe(true);
        await expect(page.locator("html")).toHaveAttribute("data-crecy-surface", "living");
        const communityDestination = await verifyScopedSurface(page, "resident", community);
        const storedCommunityPairs = new Set((await storedHostSessionCookies(context, community))
          .map(({ name, value }) => `${name}=${value}`));
        const apexHome = `${distinctAuthSurfaces.resident.origin}/home`;
        const apexReturn = await page.goto(apexHome);
        expect(apexReturn?.status()).toBe(200);
        expect(page.url()).toBe(apexHome);
        if (!apexReturn) throw new Error("The Living apex was unavailable after community sign-in.");
        const apexRequestPairs = await sentSessionCookiePairs(apexReturn.request());
        expect(apexRequestPairs.length).toBeGreaterThan(0);
        expect(apexRequestPairs.some((pair) => storedCommunityPairs.has(pair))).toBe(false);
        expect(await sessionCookies(context, distinctAuthSurfaces.resident.origin)).toEqual(priorResidentCookies);
        for (const origin of [distinctRoutingSurfaces.marketing, distinctRoutingSurfaces.www, distinctRoutingSurfaces.rentals]) {
          expect(await sessionCookies(context, origin)).toHaveLength(0);
        }
        for (const { origin, home } of Object.values(distinctAuthSurfaces)) {
          await page.goto(`${origin}${home}`);
          await expect(page).toHaveURL(`${origin}${home}`);
        }
        await testInfo.attach("distinct-host-local-auth", { contentType: "application/json", body: JSON.stringify({
          revision: config.revision, buildId: config.buildId, viewport, localAuthOnly: true, sessions: evidence,
        }, null, 2) });
        await testInfo.attach("distinct-host-configured-routing", { contentType: "application/json", body: JSON.stringify({
          revision: config.revision, buildId: config.buildId, viewport, ...publicRouting, publicHostsWithoutSessionCookies: true,
          community: { origin: community, signedOutAfterLivingApexSignIn: true, ...communityConfirmation,
            scopedDestination: communityDestination, hostOnlySession: true, cookieChunks: communityCookies.length,
            noApexCookieOnCommunityRequest: true, noCommunityCookieOnApexRequest: true },
        }, null, 2) });
        await context.close();
      } finally {
        await browser.close();
      }
    });
  });
}
