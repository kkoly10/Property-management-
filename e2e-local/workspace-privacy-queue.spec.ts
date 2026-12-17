import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { enrollLocalAuthenticator } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";

const api = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const database = process.env.CRECY_WORKSPACE_PRIVACY_E2E_DB_URL!;
const closure = "/settings/organization-closure";
const privacy = "/settings/privacy";
const holdText = "One or more jobs are blocked by a legal or retention hold.";
const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

function nativeSql(statement: string) {
  if (new URL(api).hostname !== "127.0.0.1" || new URL(database).hostname !== "127.0.0.1"
    || new URL(api).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Workspace privacy qualification requires its disposable loopback Auth and database.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database, "-f", "-"], { env, input: statement, encoding: "utf8", timeout: 15_000 });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return result.stdout.trim();
}

test("an MFA owner follows closure blockers into older active privacy cases and terminal holds", async ({ page }, testInfo) => {
  const postgres = nativeSql("show server_version;");
  expect(postgres).toMatch(/^17\./);
  const admin = createClient(api, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const identity = async (label: string) => {
    const email = `privacy-queue-${label}-${randomUUID()}@example.invalid`;
    const password = `fixture-${randomUUID()}`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user?.email_confirmed_at) throw new Error("The disposable verified identity was not created.");
    return { id: created.data.user.id, email, password };
  };
  const [owner, requester] = await Promise.all([identity("owner"), identity("requester")]);
  const organization = randomUUID();
  const prefix = randomUUID().slice(0, 24);
  const caseId = (number: number) => `${prefix}${String(number).padStart(12, "0")}`;
  nativeSql(`begin;
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values (${quote(organization)},'Synthetic privacy queue',${quote(organization)},'US','en-US','UTC','property_manager',${quote(owner.id)});
    insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values (${quote(organization)},${quote(owner.id)},'org_owner','active');
    insert into public.privacy_requests(id,organization_id,requester_user_id,request_type,jurisdiction_code,controller_role,status,
      submitted_at,created_at,due_at,completed_at,identity_verification_status,identity_verified_at,identity_verified_by_user_id)
      select (${quote(prefix)}||lpad(position::text,12,'0'))::uuid,${quote(organization)}::uuid,${quote(requester.id)}::uuid,
        case position when 1 then 'access' when 36 then 'deletion' else 'correction' end,
        case position when 1 then 'US-CA' when 36 then 'US-VA' end,
        'operator',case when position<=35 then 'operator_action_required' else 'denied' end,
        created,created,created+interval '30 days',case when position>35 then created+interval '1 day' end,
        case when position=36 then 'verified' else 'pending' end,
        case when position=36 then created end,case when position=36 then ${quote(owner.id)}::uuid end
      from generate_series(1,168) position
      cross join lateral (select case when position<=35 then '2026-01-01 UTC'::timestamptz
        when position<=67 then '2026-02-01 UTC'::timestamptz else '2026-03-01 UTC'::timestamptz end as created) dates;
    insert into private.privacy_request_jobs(privacy_request_id,job_type,status)
      select (${quote(prefix)}||lpad(position::text,12,'0'))::uuid,'discover','blocked_by_hold'
      from generate_series(36,67) position;
    commit;`);

  // Only the synthetic inserts above establish case state. Every browser request for a mutation is blocked.
  const writes: string[] = [];
  await page.route("**/api/v1/privacy/requests**", async (route) => {
    const request = route.request();
    if (request.method() === "GET") return route.continue();
    writes.push(request.method());
    return route.abort();
  });
  const history = page.getByRole("region", { name: "Request history" });
  const cards = history.locator('[data-slot="card"]');
  const queue = page.getByRole("navigation", { name: "Workspace privacy case filters" });
  const active = page.getByRole("link", { name: "Active privacy requests", exact: true });
  const holds = page.getByRole("link", { name: "Privacy cases with a recorded hold", exact: true });
  const older = page.getByRole("link", { name: "Older requests", exact: true });
  const matchesFilter = (url: URL, selected: string, before: string | null = null) => url.pathname === privacy
    && url.searchParams.get("view") === "workspace" && url.searchParams.get("queue") === selected
    && url.searchParams.get("returnTo") === closure && url.searchParams.get("before") === before;

  await test.step("access the actual owner-only closure links with local MFA", async () => {
    await signIn(page, owner.email, owner.password, closure);
    await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
    await expect(active).toHaveCount(0);
    await expect(holds).toHaveCount(0);
    await page.getByRole("link", { name: "Continue to security check" }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/settings/security/mfa" && url.searchParams.get("returnTo") === closure);
    await enrollLocalAuthenticator(page);
    await expect(page).toHaveURL(closure);
    await expect(active.locator("xpath=../following-sibling::dd")).toHaveText("35");
    await expect(holds.locator("xpath=../following-sibling::dd")).toHaveText("32");
  });

  await test.step("page active cases beyond the 30-row boundary", async () => {
    await active.click();
    await expect(page).toHaveURL((url) => matchesFilter(url, "open"));
    await expect(queue.getByRole("link", { name: "Active cases (35)", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(queue.getByRole("link", { name: "All cases (168)", exact: true })).toBeVisible();
    await expect(cards).toHaveCount(30);
    await expect(history.getByText(/US-CA/)).toHaveCount(0);
    await older.click();
    await expect(page).toHaveURL((url) => matchesFilter(url, "open", caseId(6)));
    await expect(cards).toHaveCount(5);
    const oldest = cards.filter({ hasText: "US-CA" });
    await expect(oldest).toBeVisible();
    await expect(oldest.getByText("operator action required", { exact: true })).toBeVisible();
    await expect(older).toHaveCount(0);
    await page.getByRole("link", { name: "Back", exact: true }).click();
    await expect(page).toHaveURL(closure);
  });

  await test.step("find the exact older denied case whose hold remains active", async () => {
    await holds.click();
    await expect(page).toHaveURL((url) => matchesFilter(url, "holds"));
    await expect(queue.getByRole("link", { name: "Legal and retention holds (32)", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(cards).toHaveCount(30);
    await expect(history.getByText(holdText, { exact: true })).toHaveCount(30);
    await expect(history.getByText(/US-VA/)).toHaveCount(0);
    await older.click();
    await expect(page).toHaveURL((url) => matchesFilter(url, "holds", caseId(38)));
    await expect(cards).toHaveCount(2);
    const terminal = cards.filter({ hasText: "US-VA" });
    await expect(terminal).toBeVisible();
    await expect(terminal.getByRole("heading", { name: "Delete eligible information", exact: true })).toBeVisible();
    await expect(terminal.getByText("denied", { exact: true })).toBeVisible();
    await expect(terminal.getByText("identity verified", { exact: true })).toBeVisible();
    await expect(terminal.getByText(holdText, { exact: true })).toBeVisible();
    await expect(terminal.getByRole("link", { name: "View receipt" })).toHaveCount(0);
    await expect(older).toHaveCount(0);
  });

  expect(writes).toEqual([]);
  await testInfo.attach("workspace privacy queue", { body: JSON.stringify({ postgres, ownerMfa: true,
    all: 168, newerUnheld: 101, activePageSizes: [30, 5], holdPageSizes: [30, 2], terminalHoldObserved: true,
    otherRequesterReceiptHidden: true, privacyMutations: writes.length }, null, 2), contentType: "application/json" });
});
