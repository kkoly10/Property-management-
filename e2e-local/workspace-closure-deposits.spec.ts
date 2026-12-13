import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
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

function prepareClosedTenancy(ownerId: string, propertyName: string, unitCode: string) {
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
  return { org, tenancy };
}

function prepareTenancy(ownerId: string, propertyName: string, unitCode: string, custodian: string) {
  const { org, tenancy } = prepareClosedTenancy(ownerId, propertyName, unitCode);
  const [o, t] = [org, tenancy].map(q);
  const effectiveOn = nativeSql<string>("select to_json(current_date);");
  const record = (version: number, entry: Record<string, unknown>) => nativeSql<{ entryId: string }>(`begin;
    set local role authenticated; set local request.jwt.claims=${q(JSON.stringify({ sub: ownerId, role: "authenticated", aal: "aal2" }))};
    select public.record_tenancy_deposit_entry(${o},${t},${version},${q(randomUUID())},${q(JSON.stringify(entry))}::jsonb);
    commit;`);
  record(0, { kind: "obligation", amountMinor: 50000, effectiveOn });
  const receipt = record(1, { kind: "receipt", amountMinor: 50000, effectiveOn, custodian, confirmed: true, reference: "Fixture custody receipt" });
  return { org, tenancy, receiptId: receipt.entryId };
}

function confirmedClosureUsers(prefix: string) {
  const nonce = randomUUID().slice(0, 12);
  const service = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  return async (role: string) => {
    const email = `${prefix}-${role}-${nonce}@example.invalid`;
    const password = "fixture-" + randomUUID();
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user?.email_confirmed_at) throw new Error("Could not create the confirmed local identity.");
    return { email, password, id: data.user.id };
  };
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
  const user = confirmedClosureUsers("closure-deposit");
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

type PendingPayment = { id: string; reference: string; status: "created" | "pending" };

function seedPendingPayments(tenancy: string, ownerId: string, payments: PendingPayment[]) {
  const values = payments.map(({ id, reference, status }, index) =>
    `(${q(id)}::uuid,${q(reference)},${q(status)}::public.payment_status,${index})`).join(",");
  nativeSql(`insert into public.payments(id,organization_id,operating_entity_id,accounting_book_id,receivable_account_id,
      tenancy_id,public_reference,payment_source,amount_minor,currency_code,status,created_by,created_at)
    select fixture.id,t.organization_id,p.operating_entity_id,p.accounting_book_id,t.receivable_account_id,t.id,
      fixture.reference,'provider',12345,'USD',fixture.status,${q(ownerId)},
      statement_timestamp()-make_interval(mins=>fixture.position)
    from public.tenancies t join public.properties p on p.organization_id=t.organization_id and p.id=t.property_id
    cross join (values ${values}) fixture(id,reference,status,position)
    where t.id=${q(tenancy)};`);
}

type PaymentRecord = {
  id: string;
  public_reference: string;
  status: string;
  version: number;
  journal_transaction_id: string | null;
  receipt_document_id: string | null;
  received_at: string | null;
  updated_at: string;
};

type PendingPaymentTrace = {
  pendingCount: number;
  payments: PaymentRecord[];
  effects: Record<string, number>;
  providers: Record<string, number>;
};

function pendingPaymentTrace(org: string) {
  const id = q(org);
  return nativeSql<PendingPaymentTrace>(`begin read only;
    select jsonb_build_object(
      'pendingCount',(select count(*) from public.payments where organization_id=${id} and status in ('created','pending')),
      'payments',coalesce((select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.organization_id=${id}),'[]'::jsonb),
      'effects',jsonb_build_object(
        'charges',(select count(*) from public.charges where organization_id=${id}),
        'journals',(select count(*) from public.journal_transactions where organization_id=${id}),
        'journalEntries',(select count(*) from public.journal_entries where organization_id=${id}),
        'allocations',(select count(*) from public.payment_allocations where organization_id=${id}),
        'attempts',(select count(*) from public.payment_attempts where organization_id=${id}),
        'documents',(select count(*) from public.documents where organization_id=${id}),
        'reviews',(select count(*) from private.organization_closure_actions where organization_id=${id}),
        'commands',(select count(*) from private.idempotency_records where organization_id=${id}),
        'audits',(select count(*) from audit.audit_events where organization_id=${id}),
        'outbox',(select count(*) from private.outbox_events where organization_id=${id}),
        'notifications',(select count(*) from private.notification_jobs where organization_id=${id})),
      'providers',jsonb_build_object(
        'stripeConnections',(select count(*) from public.provider_connections),
        'stripePaymentWebhooks',(select count(*) from private.provider_webhook_events),
        'platformBillingWebhooks',(select count(*) from private.platform_billing_events),
        'resendEvents',(select count(*) from private.resend_notification_events),
        'notificationDeliveries',(select count(*) from private.notification_deliveries)));
    rollback;`);
}

test("closure readiness opens exact pending payments and recovers a terminal cursor", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3256");
  const postgres = nativeSql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const paymentsPath = readinessPath + "/payments";
  const countLabel = "Pending payments";
  const user = confirmedClosureUsers("closure-payment");
  const [owner, admin, outsider] = await Promise.all([user("owner"), user("admin"), user("outsider")]);
  const current = prepareClosedTenancy(owner.id, "Selected payment property", "Unit A");
  const foreign = prepareClosedTenancy(outsider.id, "Foreign payment property", "Unit B");
  nativeSql(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
    values(${q(current.org)},${q(admin.id)},'org_admin','active');`);
  const cohort: PendingPayment[] = Array.from({ length: 26 }, (_, index) => ({
    id: randomUUID(), reference: "PAY-CLOSURE-" + String(index + 1).padStart(2, "0"),
    status: index === 0 || index === 25 ? "created" : "pending",
  }));
  const foreignPayment = { id: randomUUID(), reference: "PAY-CLOSURE-FOREIGN", status: "pending" } as const;
  seedPendingPayments(current.tenancy, owner.id, cohort);
  seedPendingPayments(foreign.tenancy, outsider.id, [foreignPayment]);
  const before = pendingPaymentTrace(current.org);
  const foreignBefore = pendingPaymentTrace(foreign.org);
  expect(before.pendingCount).toBe(26);
  expect(foreignBefore.pendingCount).toBe(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, owner.email, owner.password, paymentsPath);
  await expect(page.getByText("Verify your authenticator", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Review payment", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Continue to security check" }).click();
  await enrollLocalAuthenticator(page);
  await expect(page).toHaveURL(paymentsPath);

  await page.goto(readinessPath);
  const financial = page.locator("[data-slot=card]").filter({ has: page.getByRole("heading", { name: "Financial obligations", exact: true }) });
  const liveCount = financial.getByText(countLabel, { exact: true }).locator("..").locator("dd");
  await expect(liveCount).toHaveText("26");
  await financial.getByRole("link", { name: countLabel, exact: true }).click();
  await expect(page).toHaveURL(paymentsPath);
  await expect(page.getByRole("heading", { name: countLabel, exact: true })).toBeVisible();
  await expect(page.getByText("Showing 25 of 26 pending payments", { exact: true })).toBeVisible();
  const reviewLinks = page.getByRole("link", { name: "Review payment", exact: true });
  await expect(reviewLinks).toHaveCount(25);
  await expect(page.getByText(/^Payment created · Created /).first()).toBeVisible();
  await expect(page.getByText(/^Payment pending · Created /).first()).toBeVisible();
  await expect(page.getByText(foreignPayment.reference, { exact: true })).toHaveCount(0);

  const nextHref = await page.getByRole("link", { name: "Next page", exact: true }).getAttribute("href");
  expect(nextHref).not.toBeNull();
  const next = new URL(nextHref!, baseURL);
  const target = cohort.find(({ id }) => id === next.searchParams.get("after"));
  expect(target?.status).toBe("pending");
  if (!target) throw new Error("The closure cursor did not identify a seeded payment.");
  expect(next.pathname).toBe(paymentsPath);
  const detail = "/app/payments/" + target.id;
  await expect(page.getByText(target.reference, { exact: true })).toBeVisible();
  await reviewLinks.and(page.locator(`a[href="${detail}"]`)).click();
  await expect(page).toHaveURL(detail);
  await expect(page.getByRole("heading", { name: target.reference, exact: true })).toBeVisible();
  await expect(page.getByText("Awaiting provider confirmation", { exact: true })).toBeVisible();
  await expect(page.getByText("This initiated payment has no receipt or financial journal yet.", { exact: false })).toBeVisible();
  await expect(page.getByRole("link", { name: "View historical receipt", exact: true })).toHaveCount(0);
  await expect(page.getByText("No allocation rows.", { exact: true })).toBeVisible();

  await page.goto(paymentsPath + "?after=" + foreignPayment.id);
  await expect(page.getByText("This payment page is unavailable", { exact: true })).toBeVisible();
  await expect(reviewLinks).toHaveCount(0);
  await expect(page.getByText(foreignPayment.reference, { exact: true })).toHaveCount(0);

  const adminContext = await browser.newContext({ baseURL });
  try {
    const adminPage = await adminContext.newPage();
    await signIn(adminPage, admin.email, admin.password, readinessPath);
    await adminPage.getByRole("link", { name: "Continue to security check" }).click();
    await enrollLocalAuthenticator(adminPage);
    await expect(adminPage).toHaveURL(readinessPath);
    await expect(adminPage.getByText(countLabel, { exact: true }).locator("..").locator("dd")).toHaveText("26");
    await expect(adminPage.getByRole("link", { name: countLabel, exact: true })).toHaveCount(0);
    await adminPage.goto(paymentsPath);
    await expect(adminPage.getByText("Workspace ownership required", { exact: true })).toBeVisible();
    await expect(adminPage.getByRole("link", { name: "Review payment", exact: true })).toHaveCount(0);
  } finally {
    await adminContext.close();
  }

  await page.goto(paymentsPath);
  await page.getByRole("link", { name: "Next page", exact: true }).click();
  await expect(page).toHaveURL(next.pathname + next.search);
  await expect(page.getByText("Showing 1 of 26 pending payments", { exact: true })).toBeVisible();
  await expect(reviewLinks).toHaveCount(1);
  expect(pendingPaymentTrace(current.org)).toEqual(before);
  expect(pendingPaymentTrace(foreign.org)).toEqual(foreignBefore);
  const original = before.payments.find(({ id }) => id === target.id);
  expect(original).toMatchObject({ status: "pending", journal_transaction_id: null, receipt_document_id: null, received_at: null });
  if (!original) throw new Error("The cursor payment was missing from the initial database snapshot.");

  // Simulate an external terminal outcome only in the isolated fixture. The browser has no transition action.
  const terminal = nativeSql<PaymentRecord>(`update public.payments p set status='failed',version=version+1
    where p.organization_id=${q(current.org)} and p.id=${q(target.id)} and p.status='pending'
      and p.journal_transaction_id is null and p.receipt_document_id is null returning to_jsonb(p);`);
  expect(terminal).toEqual({ ...original, status: "failed", version: original.version + 1, updated_at: terminal.updated_at });
  const afterTransition = pendingPaymentTrace(current.org);
  expect(afterTransition).toEqual({ ...before, pendingCount: 25,
    payments: before.payments.map((item) => item.id === target.id ? terminal : item) });

  await page.reload();
  await expect(page.getByText("This payment page is unavailable", { exact: true })).toBeVisible();
  await expect(reviewLinks).toHaveCount(0);
  await page.getByRole("link", { name: "First page", exact: true }).click();
  await expect(page).toHaveURL(paymentsPath);
  await expect(page.getByText("Showing 25 of 25 pending payments", { exact: true })).toBeVisible();
  await expect(reviewLinks).toHaveCount(25);
  await expect(page.getByText(target.reference, { exact: true })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Next page", exact: true })).toHaveCount(0);
  await page.goto(readinessPath);
  await expect(liveCount).toHaveText("25");
  expect(pendingPaymentTrace(current.org)).toEqual(afterTransition);
  expect(pendingPaymentTrace(foreign.org)).toEqual(foreignBefore);

  const sha256 = (data: PendingPaymentTrace) => createHash("sha256").update(JSON.stringify(data)).digest("hex");
  await testInfo.attach("native closure pending payment readback", {
    body: JSON.stringify({ postgres, counts: [26, 25], beforePageSizes: [25, 1], recoveredPageSize: 25,
      paymentId: target.id, publicReference: target.reference, detailPath: detail, originalStatus: "pending",
      terminalStatus: "failed", terminalTransition: "synthetic fixture update",
      exactDetailNoReceiptOrJournal: true, ownerAal1Denied: true, nonownerDenied: true,
      foreignCursorDenied: true, terminalCursorRecovered: true, reviewReadOnly: true, siblingWorkspaceUnchanged: true,
      beforeSha256: sha256(before), afterSha256: sha256(afterTransition), providerCounters: before.providers }, null, 2),
    contentType: "application/json",
  });
});
