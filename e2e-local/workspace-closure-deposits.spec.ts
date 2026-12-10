import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { enrollLocalAuthenticator } from "./financial-fixture-auth";
import { signIn } from "./maintenance-fixture";

const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const databaseUrl = process.env.CRECY_WORKSPACE_CLOSURE_DEPOSITS_E2E_DB_URL!;
const readinessPath = "/settings/organization-closure";
const drilldown = readinessPath + "/deposits";
const countLabel = "Tenancies with unresolved recorded deposits";
const q = (value: string) => "'" + value.replaceAll("'", "''") + "'";

function nativeSql<T>(statement: string): T {
  const api = new URL(apiOrigin);
  const db = new URL(databaseUrl);
  if (api.hostname !== "127.0.0.1" || api.protocol !== "http:" || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN
    || db.hostname !== "127.0.0.1" || db.protocol !== "postgresql:" || db.pathname !== "/postgres") {
    throw new Error("Closure deposit qualification requires the selected disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("PG")) delete env[key];
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", databaseUrl, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error("Disposable PostgreSQL command failed. " + (result.stderr?.trim() || "No response."));
  return JSON.parse(result.stdout.trim() || "null") as T;
}

function prepareTenancy(ownerId: string, propertyName: string, unitCode: string, custodian: string) {
  const [org, entity, book, property, unit, household, account, lease, tenancy] = Array.from({ length: 9 }, () => randomUUID());
  const [o, e, b, p, u, h, a, l, t] = [org, entity, book, property, unit, household, account, lease, tenancy].map(q);
  const actor = q(ownerId);
  nativeSql(`begin;
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values(${o},${q(propertyName + " workspace")},${o},'US','en-US','UTC','property_manager',${actor});
    insert into public.organization_memberships(organization_id,user_id,role_code,status) values(${o},${actor},'org_owner','active');
    insert into public.organization_subscriptions(organization_id,plan_code,country_price_book,trial_ends_at)
      values(${o},'growth','US',now()+interval '1 day');
    insert into public.operating_entities(id,organization_id,legal_name,display_name,country_code,entity_type,created_by)
      values(${e},${o},'Local entity','Local entity','US','company',${actor});
    insert into public.accounting_books(id,organization_id,operating_entity_id,name,functional_currency_code)
      values(${b},${o},${e},'Local book','USD');
    insert into public.properties(id,organization_id,operating_entity_id,accounting_book_id,country_profile_id,name,property_type,country_code,address_line1,time_zone)
      values(${p},${o},${e},${b},(select id from public.country_profiles where code='US_NATIONAL'),${q(propertyName)},'single_family','US','Fixture address','UTC');
    insert into public.units(id,organization_id,property_id,unit_code) values(${u},${o},${p},${q(unitCode)});
    insert into public.households(id,organization_id,display_name) values(${h},${o},'Private synthetic household');
    insert into public.receivable_accounts(id,organization_id,accounting_book_id,public_reference,currency_code)
      values(${a},${o},${b},${a},'USD');
    insert into public.leases(id,organization_id,property_id,unit_id,household_id,country_profile_id,start_date,end_date,rent_amount_minor,currency_code)
      values(${l},${o},${p},${u},${h},(select country_profile_id from public.properties where id=${p}),
        current_date-30,current_date-2,100000,'USD');
    insert into public.tenancies(id,organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,possession_start,possession_end,status)
      values(${t},${o},${p},${u},${h},${l},${a},current_date-30,current_date-2,'closed');
    commit;`);
  const effectiveOn = nativeSql<string>("select to_json(current_date);");
  const record = (version: number, entry: Record<string, unknown>) => nativeSql<{ entryId: string }>(`begin;
    set local role authenticated; set local request.jwt.claims=${q(JSON.stringify({ sub: ownerId, role: "authenticated", aal: "aal2" }))};
    select public.record_tenancy_deposit_entry(${o},${t},${version},${q(randomUUID())},${q(JSON.stringify(entry))}::jsonb);
    commit;`);
  record(0, { kind: "obligation", amountMinor: 50000, effectiveOn });
  const receipt = record(1, { kind: "receipt", amountMinor: 50000, effectiveOn, custodian, confirmed: true, reference: "Fixture custody receipt" });
  return { org, tenancy, receiptId: receipt.entryId };
}

type Readback = {
  status: string;
  liveCount: number;
  reviews: { id: string; status: string; version: number; readiness: unknown }[];
  deposits: { id: string; kind: string; tenancyId: string; amount: number; target: string | null }[];
  effects: Record<string, number>;
};

function snapshot(org: string) {
  const id = q(org);
  return nativeSql<Readback>(`begin read only;
    select jsonb_build_object('status',(select status from public.organizations where id=${id}),
      'liveCount',(select count(*) from private.workspace_unresolved_deposit_tenancies(${id})),
      'reviews',coalesce((select jsonb_agg(jsonb_build_object('id',r.case_id,'status',r.status,'version',r.case_version,
        'readiness',r.readiness) order by r.case_version) from private.organization_closure_actions r where r.organization_id=${id}),'[]'::jsonb),
      'deposits',coalesce((select jsonb_agg(jsonb_build_object('id',d.id,'kind',d.kind,'tenancyId',d.tenancy_id,
        'amount',d.amount_minor,'target',d.target_id) order by d.version)
        from private.tenancy_deposit_entries d where d.organization_id=${id}),'[]'::jsonb),
      'effects',jsonb_build_object(
        'charges',(select count(*) from public.charges where organization_id=${id}),
        'journals',(select count(*) from public.journal_transactions where organization_id=${id}),
        'payments',(select count(*) from public.payments where organization_id=${id}),
        'notificationJobs',(select count(*) from private.notification_jobs where organization_id=${id}),
        'stripeConnections',(select count(*) from public.provider_connections),
        'stripePaymentWebhooks',(select count(*) from private.provider_webhook_events),
        'platformBillingWebhooks',(select count(*) from private.platform_billing_events),
        'resendEvents',(select count(*) from private.resend_notification_events),
        'notificationDeliveries',(select count(*) from private.notification_deliveries)
      ));
    commit;`);
}

test("closure readiness opens the exact deposit register and retains the saved count after an external refund", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3256");
  const postgres = nativeSql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const nonce = randomUUID().slice(0, 12);
  const service = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  async function user(role: string) {
    const email = "closure-deposit-" + role + "-" + nonce + "@example.invalid";
    const password = "fixture-" + randomUUID();
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user?.email_confirmed_at) throw new Error("Could not create the confirmed local identity.");
    return { email, password, id: data.user.id };
  }

  const [owner, admin, outsider] = await Promise.all([user("owner"), user("admin"), user("outsider")]);
  const current = prepareTenancy(owner.id, "Selected deposit property", "Unit A", "Private custodian marker");
  const sibling = prepareTenancy(outsider.id, "Other deposit property", "Unit B", "Foreign custodian marker");
  nativeSql(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${q(current.org)},${q(admin.id)},'org_admin','active');`);
  const foreignBefore = snapshot(sibling.org);

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner.email, owner.password, drilldown);
  await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Review deposit register" })).toHaveCount(0);
  await page.getByRole("link", { name: "Continue to security check" }).click();
  await enrollLocalAuthenticator(page);
  await expect(page).toHaveURL(drilldown);
  await expect(page.getByRole("heading", { name: "Selected deposit property · Unit A" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Review deposit register" })).toHaveCount(1);
  await expect(page.getByText("Closed tenancy", { exact: true })).toBeVisible();
  await expect(page.getByText("Recorded funds await disposition", { exact: true })).toBeVisible();
  await expect(page.getByText(/Private synthetic household|custodian marker|Other deposit property|\$500\.00/i)).toHaveCount(0);

  const adminContext = await browser.newContext({ baseURL });
  try {
    const adminPage = await adminContext.newPage();
    await signIn(adminPage, admin.email, admin.password, readinessPath);
    await adminPage.getByRole("link", { name: "Continue to security check" }).click();
    await enrollLocalAuthenticator(adminPage);
    await expect(adminPage).toHaveURL(readinessPath);
    const adminCount = adminPage.getByText(countLabel, { exact: true }).locator("..");
    await expect(adminCount.locator("dd")).toHaveText("1");
    await expect(adminPage.getByRole("link", { name: countLabel })).toHaveCount(0);
    await adminPage.goto(drilldown);
    await expect(adminPage.getByText("Workspace ownership required", { exact: true })).toBeVisible();
    await expect(adminPage.getByRole("link", { name: "Review deposit register" })).toHaveCount(0);
  } finally {
    await adminContext.close();
  }
  await page.goto(drilldown + "?after=" + sibling.tenancy);
  await expect(page.getByText("This page is unavailable", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Review deposit register" })).toHaveCount(0);

  await page.getByRole("link", { name: "Back to closure readiness" }).click();
  await page.getByRole("button", { name: "Request closure review" }).click();
  await expect(page.getByText(/^Review requested/)).toBeVisible();
  await page.getByRole("button", { name: "Record current readiness" }).click();
  await expect(page.getByText(/^Readiness reviewed/)).toBeVisible();
  const saved = snapshot(current.org);
  expect(saved.liveCount).toBe(1);
  expect(saved.reviews).toHaveLength(2);
  expect(saved.reviews[1]).toMatchObject({ version: 2, status: "reviewed", readiness: { counts: { unresolvedDepositTenancies: 1 } } });

  await page.getByRole("link", { name: countLabel, exact: true }).click();
  await expect(page).toHaveURL(drilldown);
  await page.getByRole("link", { name: "Review deposit register", exact: true }).click();
  await expect(page).toHaveURL("/app/tenancies/" + current.tenancy + "/closeout#tenancy-deposit");
  const register = page.locator("#tenancy-deposit");
  await expect(register.getByRole("heading", { name: "Security deposit", exact: true })).toBeVisible();
  await expect(register.getByText("Custody Private custodian marker", { exact: true })).toBeVisible();
  const held = register.getByText("Still held externally", { exact: true }).locator("..").locator("dd");
  await expect(held).toHaveText("$500.00");
  await register.getByLabel("Entry type").selectOption("refund");
  await register.getByLabel("Source receipt").selectOption(current.receiptId);
  await register.getByLabel("Amount (USD)").fill("500.00");
  await register.getByLabel("External evidence reference").fill("Synthetic refund receipt");
  await register.getByLabel("I confirm that this activity already occurred outside Crecy.").check();
  await register.getByRole("button", { name: "Save deposit record", exact: true }).click();
  await expect(register.getByText("Deposit record saved.", { exact: true })).toBeVisible();
  await expect(held).toHaveText("$0.00");

  await page.goto(readinessPath);
  const liveCount = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: "Financial obligations", exact: true }) })
    .getByText(countLabel, { exact: true }).locator("..").locator("dd");
  await expect(liveCount).toHaveText("0");
  await expect(page.getByRole("link", { name: countLabel })).toHaveCount(0);
  await page.getByText("Saved readiness receipt", { exact: true }).click();
  const retained = page.locator("details").filter({ hasText: "Saved readiness receipt" }).getByText(countLabel, { exact: true }).locator("..").locator("dd");
  await expect(retained).toHaveText("1");
  await page.goto(drilldown);
  await expect(page.getByText("No unresolved recorded deposits to review.", { exact: true })).toBeVisible();

  const after = snapshot(current.org);
  expect(after).toMatchObject({ status: saved.status, liveCount: 0 });
  expect(after.reviews).toEqual(saved.reviews);
  expect(after.effects).toEqual(saved.effects);
  expect(after.deposits).toHaveLength(3);
  expect(after.deposits.slice(0, 2)).toEqual(saved.deposits);
  expect(after.deposits[2]).toMatchObject({ kind: "refund", tenancyId: current.tenancy, amount: 50000, target: current.receiptId });
  expect(snapshot(sibling.org)).toEqual(foreignBefore);
  await testInfo.attach("native closure deposit readback", {
    body: JSON.stringify({ postgres, saved, after, foreignBefore }, null, 2), contentType: "application/json",
  });
});
