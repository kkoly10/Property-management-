import { chromium, expect, test, type BrowserContext, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { distinctAuthEnvironment, distinctAuthSurfaces, withDistinctAuthTls } from "./distinct-host-auth-fixture";
import { allowsDistinctAuthRequest } from "./distinct-host-auth-renderer.mjs";

type Audience = keyof typeof distinctAuthSurfaces;

const authCookieName = /^sb-[\w-]+-auth-token(?:\.\d+)?$/;
const signedOutCopy: Record<Audience, string> = {
  operator: "Continue to your operator workspace.", owner: "Continue to your owner portal.", resident: "Continue to your resident portal.",
};

async function sessionCookies(context: BrowserContext, origin: string) {
  return (await context.cookies([origin])).filter(({ name }) => authCookieName.test(name)).map(({ domain, path, sameSite }) => ({ domain, path, sameSite }));
}

async function confirmOnHost(page: Page, audience: Audience, tokenHash: string) {
  const { origin, home } = distinctAuthSurfaces[audience];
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

async function verifyScopedSurface(page: Page, audience: Audience) {
  const origin = distinctAuthSurfaces[audience].origin;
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
        const evidence = [];
        for (const audience of ["operator", "owner", "resident"] as const) {
          const { origin, home, emailVariable, chrome } = distinctAuthSurfaces[audience];
          const signedOut = await page.goto(`${origin}${home}`);
          expect(signedOut?.status()).toBe(200);
          expect(new URL(page.url()).origin).toBe(origin);
          expect(new URL(page.url()).pathname).toBe("/login");
          expect(new URL(page.url()).searchParams.get("next")).toBe(home);
          expect(await sessionCookies(context, origin)).toHaveLength(0);
          await expect(page.getByText(signedOutCopy[audience], { exact: true })).toBeVisible();

          const email = process.env[emailVariable]!;
          // Local Auth generates the trusted one-time credential without any email dispatch.
          const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
          const hash = data?.properties?.hashed_token;
          if (error || !hash || data.user?.email !== email || !data.user.email_confirmed_at) {
            throw new Error(`Could not mint a credential for the confirmed local ${audience} fixture.`);
          }
          const confirmed = await confirmOnHost(page, audience, hash);
          const cookies = await sessionCookies(context, origin);
          expect(cookies.length).toBeGreaterThan(0);
          expect(cookies.every(({ domain, path, sameSite }) => domain === new URL(origin).hostname && path === "/" && sameSite === "Lax")).toBe(true);
          await expect(page.locator("html")).toHaveAttribute("data-crecy-surface", chrome);
          const scopedDestination = await verifyScopedSurface(page, audience);
          evidence.push({ audience, origin, signedOut: true, ...confirmed, scopedDestination, hostOnlySession: true, cookieChunks: cookies.length });
        }
        for (const { origin, home } of Object.values(distinctAuthSurfaces)) {
          await page.goto(`${origin}${home}`);
          await expect(page).toHaveURL(`${origin}${home}`);
        }
        await testInfo.attach("distinct-host-local-auth", { contentType: "application/json", body: JSON.stringify({
          revision: config.revision, buildId: config.buildId, viewport, localAuthOnly: true, sessions: evidence,
        }, null, 2) });
        await context.close();
      } finally {
        await browser.close();
      }
    });
  });
}
