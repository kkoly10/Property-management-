import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { prepareMaintenancePostgresFixture, quote } from "../scripts/maintenance-postgres-fixture.mjs";

const databaseUrl = process.env.CRECY_OWNER_DIRECTORY_E2E_DB_URL!;
const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const directoryPath = "/app/owners";
const pageSize = 25;
const tailName = "Zed local directory owner";
type Owner = { id: string; name: string; status: "active" | "inactive" | "archived" };

function localSql(url: string, statement: string) {
  if (url !== databaseUrl || new URL(url).hostname !== "127.0.0.1" || new URL(apiOrigin).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Owner directory qualification requires its selected disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("PG")) delete env[key];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", url, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return result.stdout.trim();
}

async function signIn(page: Page, email: string, password: string, next = directoryPath) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.goto(next);
}

const ownerLinks = (page: Page) => page.locator(`main a[href^="${directoryPath}/"]`);
const ownerHref = (owner: Owner) => `${directoryPath}/${owner.id}`;
const continuation = (view: "all" | "active" | "history", id: string) => `${directoryPath}?view=${view}&after=${view}.${id}`;

async function expectRows(page: Page, rows: Owner[], total: number) {
  await expect(page.getByText(`${total} ${total === 1 ? "owner" : "owners"}.`, { exact: true })).toBeVisible();
  await expect(ownerLinks(page)).toHaveCount(rows.length);
  await expect.poll(() => ownerLinks(page).evaluateAll((links) => links.map((link) => link.getAttribute("href"))))
    .toEqual(rows.map(ownerHref));
}

async function expectCursor(page: Page, view: string, owner?: Owner) {
  await expect(page).toHaveURL((url) => url.pathname === directoryPath
    && (url.searchParams.get("view") ?? "all") === view
    && url.searchParams.get("after") === (owner ? `${view}.${owner.id}` : null));
}

test("the operator owner directory pages, filters and opens exact records with workspace isolation", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3188");
  expect(localSql(databaseUrl, "show server_version;")).toMatch(/^17\./);
  const service = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 12);
  const password = `fixture-${randomUUID()}`;
  const identities = [];
  for (const label of ["admin", "scoped", "other-scoped", "portal-owner", "foreign-operator", "resident"]) {
    const email = `directory-${label}-${nonce}@example.invalid`;
    const result = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (!result.data.user?.email_confirmed_at || result.error) throw new Error(`Could not create synthetic identity ${label}.`);
    identities.push({ id: result.data.user.id, email });
  }
  const { sql, admin, predecessor, ownerA, ownerB, separateProperty, org, command, owners } =
    prepareMaintenancePostgresFixture(localSql, databaseUrl, identities);
  const tailEmail = `directory-tail-${nonce}@example.invalid`;
  sql(`insert into public.owner_entities(organization_id,display_name,entity_type,status,email)
    select ${org},case n when 1105 then ${quote(tailName)} else 'Synthetic owner '||lpad(((n-1)/3+1)::text,4,'0') end,'person',
      case n%5 when 0 then 'archived' when 1 then 'inactive' else 'active' end,
      case n when 1105 then ${quote(tailEmail)} else null end
    from generate_series(1,1105) fixture(n);`);
  const all = JSON.parse(sql(`select jsonb_agg(jsonb_build_object('id',id,'name',display_name,'status',status) order by display_name,id)
    from public.owner_entities where organization_id=${org};`)) as Owner[];
  const active = all.filter(({ status }) => status === "active");
  const history = all.filter(({ status }) => status !== "active");
  expect([all.length,active.length,history.length]).toEqual([1107,665,442]);
  expect(all[pageSize-1].name).toBe(all[pageSize].name);
  const tail = all.at(-1)!;
  expect(tail.name).toBe(tailName);
  const shares = [
    { effectiveFrom: "2025-01-01", effectiveTo: "2025-06-30", fraction: "0.60123456", share: "60.123456%", coOwnerFraction: "0.39876544", coOwnerShare: "39.876544%" },
    { effectiveFrom: "2025-07-01", effectiveTo: "2025-12-31", fraction: "0.60876543", share: "60.876543%", coOwnerFraction: "0.39123457", coOwnerShare: "39.123457%" },
  ];
  // The archived owner retains two historic interests. Each period totals exactly 100% with the other owner.
  sql(`insert into public.ownership_interests(organization_id,property_id,owner_entity_id,ownership_fraction,effective_from,effective_to)
    values ${shares.flatMap(({ effectiveFrom, effectiveTo, fraction, coOwnerFraction }) => [
      `(${org},${quote(separateProperty)},${quote(tail.id)},${quote(fraction)},${quote(effectiveFrom)},${quote(effectiveTo)})`,
      `(${org},${quote(separateProperty)},${quote(owners[0].ownerEntityId)},${quote(coOwnerFraction)},${quote(effectiveFrom)},${quote(effectiveTo)})`,
    ]).join(",")};`);

  const { organizationId: foreignOrg } = JSON.parse(sql(`set role service_role; select public.create_organization_as_actor(
    ${quote(ownerB.id)},'Foreign directory fixture',${quote(`foreign-directory-${nonce}`)},'property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','owner-directory-other-workspace');`));
  const foreign: Owner = { name: "Other workspace directory owner", status: "active", id: command(ownerB,
    `create_owner_entity(${quote(foreignOrg)},'Other workspace directory owner','person',null,null,'other-directory-owner')`).ownerEntityId };

  const operator = await browser.newContext({ baseURL, viewport: { width: 414, height: 900 } });
  const scope = await browser.newContext({ baseURL });
  const portal = await browser.newContext({ baseURL });
  const other = await browser.newContext({ baseURL });
  const [page, scopedPage, portalPage, otherPage] = await Promise.all([operator.newPage(), scope.newPage(), portal.newPage(), other.newPage()]);

  try {
    await test.step("continue through tied names and return using browser history and the directory link", async () => {
      await signIn(page, admin.email, password);
      await expect(page.getByRole("heading", { name: "Owners", exact: true })).toBeVisible();
      await expectRows(page, all.slice(0, pageSize), all.length);
      await page.getByRole("link", { name: "Next page", exact: true }).click();
      await expectCursor(page, "all", all[pageSize-1]);
      await expectRows(page, all.slice(pageSize, 2*pageSize), all.length);
      await page.getByRole("link", { name: "Next page", exact: true }).click();
      await expectCursor(page, "all", all[2*pageSize-1]);
      await expectRows(page, all.slice(2*pageSize, 3*pageSize), all.length);
      await page.goBack();
      await expectCursor(page, "all", all[pageSize-1]);
      await expectRows(page, all.slice(pageSize, 2*pageSize), all.length);
      await page.getByRole("link", { name: "First page", exact: true }).click();
      await expectCursor(page, "all");
      await expectRows(page, all.slice(0, pageSize), all.length);
    });

    await test.step("filter complete totals, reset the active cursor and recover from a wrong-filter link", async () => {
      await page.getByRole("link", { name: "Active", exact: true }).click();
      await expectCursor(page, "active");
      await expectRows(page, active.slice(0, pageSize), active.length);
      await page.getByRole("link", { name: "Next page", exact: true }).click();
      await expectCursor(page, "active", active[pageSize-1]);
      await expectRows(page, active.slice(pageSize, 2*pageSize), active.length);
      await page.getByRole("link", { name: "Inactive or archived", exact: true }).click();
      await expectCursor(page, "history");
      await expectRows(page, history.slice(0, pageSize), history.length);
      await page.goto(continuation("active", history[0].id));
      const alert = page.getByRole("alert").filter({ hasText: "Owners unavailable" });
      await expect(alert).toBeVisible();
      await expect(ownerLinks(page)).toHaveCount(0);
      await alert.getByRole("link", { name: "first page", exact: true }).click();
      await expectCursor(page, "active");
      await expectRows(page, active.slice(0, pageSize), active.length);
    });

    await test.step("follow the exact last-page owner into its own holdings", async () => {
      const finalStart = Math.floor((all.length-1)/pageSize)*pageSize;
      expect(finalStart).toBeGreaterThan(1000);
      await page.goto(continuation("all", all[finalStart-1].id));
      await expectRows(page, all.slice(finalStart), all.length);
      await expect(page.getByRole("link", { name: "Next page", exact: true })).toHaveCount(0);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
      await page.getByRole("link", { name: new RegExp(tailName) }).click();
      await expect(page).toHaveURL((url) => url.pathname === ownerHref(tail));
      await expect(page.getByRole("heading", { name: tailName, exact: true })).toBeVisible();
      await expect(page.getByText(tailEmail, { exact: true })).toBeVisible();
      const holdings = page.getByRole("listitem").filter({
        has: page.getByRole("heading", { name: "Handoff fixture separate", exact: true }),
      });
      await expect(holdings).toHaveCount(shares.length);
      for (const { effectiveFrom, effectiveTo, share, coOwnerShare } of shares) {
        const holding = holdings.filter({ hasText: `${effectiveFrom} → ${effectiveTo}` });
        await expect(holding.getByText(share, { exact: true })).toBeVisible();
        await expect(holding.getByRole("link", { name: "Management agreements", exact: true }))
          .toHaveAttribute("href", `${ownerHref(tail)}/management-agreements?property=${separateProperty}`);
        await expect(page.getByText(coOwnerShare, { exact: true })).toHaveCount(0);
      }
      await expect(page.getByText(/already allocated|121%/i)).toHaveCount(0);
      await expect(page.getByText("Statements require 100% combined ownership on each date with posted income or expenses.")).toBeVisible();
    });

    await test.step("keep scoped staff, owner portal and sibling-workspace access independent", async () => {
      await signIn(scopedPage, predecessor.email, password);
      await expectRows(scopedPage, [], 0);
      await expect(scopedPage.getByRole("link", { name: "Next page", exact: true })).toHaveCount(0);
      expect((await scopedPage.goto(ownerHref(tail)))?.status()).toBe(404);
      await expect(scopedPage.getByText(tailEmail, { exact: true })).toHaveCount(0);

      await signIn(portalPage, ownerA.email, password, "/owner");
      await expect(portalPage).toHaveURL((url) => url.pathname === "/owner");
      await portalPage.goto(directoryPath);
      await expect(ownerLinks(portalPage)).toHaveCount(0);
      await expect(portalPage.getByText("1107 owners.", { exact: true })).toHaveCount(0);

      await signIn(otherPage, ownerB.email, password);
      await expectRows(otherPage, [foreign], 1);
      await otherPage.goto(continuation("all", all[pageSize-1].id));
      const alert = otherPage.getByRole("alert").filter({ hasText: "Owners unavailable" });
      await expect(alert).toBeVisible();
      await expect(ownerLinks(otherPage)).toHaveCount(0);
      await alert.getByRole("link", { name: "first page", exact: true }).click();
      await expectRows(otherPage, [foreign], 1);
      expect((await otherPage.goto(ownerHref(tail)))?.status()).toBe(404);
      await expect(otherPage.getByText(tailEmail, { exact: true })).toHaveCount(0);
      for (const { share } of shares) {
        await expect(scopedPage.getByText(share, { exact: true })).toHaveCount(0);
        await expect(otherPage.getByText(share, { exact: true })).toHaveCount(0);
      }
    });
    await testInfo.attach("operator-owner-effective-shares", {
      contentType: "application/json",
      body: JSON.stringify({ ownerEntityId: tail.id, propertyId: separateProperty,
        effectiveShares: shares.map(({ effectiveFrom, effectiveTo, share }) => ({ effectiveFrom, effectiveTo, share })),
        noInferredPropertyTotal: true, coOwnerSharesExcluded: true, scopedStaffDenied: true, foreignWorkspaceDenied: true }),
    });
  } finally {
    await Promise.all([operator.close(), scope.close(), portal.close(), other.close()]);
  }
});
