import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { prepareMaintenancePostgresFixture, quote } from "../scripts/maintenance-postgres-fixture.mjs";

const databaseUrl = process.env.CRECY_MAINTENANCE_E2E_DB_URL!;
const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const identityLabels = ["admin", "operator", "other-staff", "owner-a", "owner-b", "resident"];

function localSql(url: string, statement: string) {
  if (url !== databaseUrl || new URL(url).hostname !== "127.0.0.1" || new URL(apiOrigin).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Estimate qualification requires its selected disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("PG")) delete env[key];
  }
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", url, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return result.stdout.trim();
}

async function signIn(page: Page, email: string, password: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${next}$`));
}

test("owners reject and reapprove a revised maintenance estimate before work starts", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3127");
  const read = <T>(expression: string) => JSON.parse(localSql(databaseUrl, expression)) as T;
  expect(localSql(databaseUrl, "show server_version;")).toMatch(/^17\./);
  const service = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 12);
  const password = `fixture-${randomUUID()}`;
  const identities = [];
  for (const label of identityLabels) {
    const email = `${label}-${nonce}@example.invalid`;
    const result = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (!result.data.user?.email_confirmed_at || result.error) throw new Error(`Could not create the confirmed local identity ${label}.`);
    identities.push({ id: result.data.user.id, email });
  }

  const { command, predecessor, ownerA, ownerB, owners, createOrder, episode, today, org } =
    prepareMaintenancePostgresFixture(localSql, databaseUrl, identities);
  expect(predecessor.id).toBe(identities[1].id);
  expect(ownerA.id).toBe(identities[3].id);
  expect(ownerB.id).toBe(identities[4].id);
  // Explicit owner review still applies below the fixture's high-value MFA threshold.
  localSql(databaseUrl, `update public.organizations set settings=settings||'{"work_order_owner_approval_threshold_minor":"500000"}' where id=${org};`);
  const seeded = createOrder(predecessor, "browser estimate", 140000);
  const requestPath = `/app/maintenance/${seeded.requestId}`;
  const order = quote(seeded.workOrderId);
  const recentRent = read<{ generatedCount: number }>(`set role service_role; select public.generate_recurring_charges(${quote(today)},
    array[${quote(episode.chargeScheduleId)}]::uuid[],${quote(`browser-estimate-rent-${nonce}`)});`);
  expect(recentRent.generatedCount).toBe(1);
  const journal = () => read<{ transactions: { id: string }[]; lines: { debit_minor: number; credit_minor: number }[] }>(`
    select jsonb_build_object(
      'transactions',(select jsonb_agg(to_jsonb(t) order by t.id) from public.journal_transactions t where t.organization_id=${org}),
      'lines',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}));`);
  const before = journal();
  expect(before.transactions).toHaveLength(1);
  expect(before.lines).toHaveLength(2);
  expect(before.lines.reduce((total, line) => total + line.debit_minor - line.credit_minor, 0)).toBe(0);

  type Approval = { id: string; owner: string; round: number; amount: number; status: string; requestedAt: string; decidedAt: string | null; reason: string | null };
  const approvals = () => read<Approval[]>(`select jsonb_agg(jsonb_build_object('id',a.id,'owner',a.owner_entity_id,
    'round',a.approval_round,'amount',a.amount_minor,'status',a.status,'requestedAt',a.requested_at,'decidedAt',a.decided_at,'reason',d.reason)
    order by a.approval_round,a.owner_entity_id) from public.owner_approval_requests a
    left join public.owner_approval_decisions d on d.approval_request_id=a.id where a.work_order_id=${order};`);
  const exactApproval = (owner: string, round: number) => {
    const row = approvals().find((approval) => approval.owner === owner && approval.round === round);
    if (!row) throw new Error(`The exact local request for approval round ${round} is missing.`);
    return row;
  };
  const initialA = exactApproval(owners[0].ownerEntityId, 1);
  const initialB = exactApproval(owners[1].ownerEntityId, 1);
  const contexts = await Promise.all([
    browser.newContext({ baseURL, viewport: { width: 414, height: 896 } }),
    browser.newContext({ baseURL, viewport: { width: 768, height: 920 } }),
    browser.newContext({ baseURL, viewport: { width: 1280, height: 900 } }),
  ]);
  const [operatorPage, ownerAPage, ownerBPage] = await Promise.all(contexts.map((context) => context.newPage()));
  const waitForPost = (page: Page, path: string) => page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === path);

  try {
    await test.step("the first owner rejects their original estimate", async () => {
      await signIn(ownerAPage, ownerA.email, password, `/owner/approvals/${initialA.id}`);
      await expect(ownerAPage.getByText("$1,400.00", { exact: true }).first()).toBeVisible();
      await ownerAPage.getByLabel("Comment").fill("Choose the permitted replacement valve");
      const receipt = waitForPost(ownerAPage, `/api/v1/owner-approvals/${initialA.id}/decision`);
      await ownerAPage.getByRole("button", { name: "Reject", exact: true }).click();
      const result = await receipt;
      expect(result.status(), await result.text()).toBe(200);
      expect(await result.json()).toMatchObject({ decision: "rejected" });
      expect(exactApproval(owners[0].ownerEntityId, 1)).toMatchObject({ status: "rejected", reason: "Choose the permitted replacement valve" });
      expect(exactApproval(owners[1].ownerEntityId, 1)).toMatchObject({ id: initialB.id, status: "canceled" });
    });

    const rejected = exactApproval(owners[0].ownerEntityId, 1);
    await test.step("a scoped operator sends the revised quote to the active owners", async () => {
      await signIn(operatorPage, predecessor.email, password, requestPath);
      const estimate = operatorPage.getByLabel("New estimate");
      await expect(estimate).toHaveValue("1400.00");
      await estimate.fill("1250.00");
      await operatorPage.getByLabel("Reason for revision").fill("Confirmed vendor price for the replacement valve");
      const receipt = waitForPost(operatorPage, `/api/v1/work-orders/${seeded.workOrderId}/estimate-approval`);
      await operatorPage.getByRole("button", { name: "Request estimate approval" }).click();
      const result = await receipt;
      expect(result.status(), await result.text()).toBe(200);
      expect(await result.json()).toMatchObject({ workOrderId: seeded.workOrderId, approvalStatus: "pending", approvalRound: 2, amountMinor: 125000 });
      await expect(operatorPage.getByText(/Owner approval pending/i).first()).toBeVisible();
      await expect(operatorPage.getByRole("button", { name: /post cost to ledger/i })).toHaveCount(0);
      await expect.poll(() => operatorPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(1);
      await operatorPage.screenshot({ path: testInfo.outputPath("414px-estimate-in-review.png"), fullPage: true });
      expect(journal()).toEqual(before);
    });

    await test.step("both owners approve their exact revised requests and the estimate remains pre-work", async () => {
      const revisedA = exactApproval(owners[0].ownerEntityId, 2);
      const revisedB = exactApproval(owners[1].ownerEntityId, 2);
      expect(revisedA.id).not.toBe(initialA.id);
      expect(revisedB.id).not.toBe(initialB.id);
      expect(revisedA.amount).toBe(125000);
      expect(revisedB.amount).toBe(125000);
      await ownerAPage.goto(`/owner/approvals/${revisedB.id}`);
      await expect(ownerAPage.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
      await ownerAPage.goto(`/owner/approvals/${revisedA.id}`);
      const responseA = waitForPost(ownerAPage, `/api/v1/owner-approvals/${revisedA.id}/decision`);
      await ownerAPage.getByRole("button", { name: "Approve", exact: true }).click();
      expect(await (await responseA).json()).toMatchObject({ decision: "approved", workOrderApprovalStatus: "pending", workOrderStatus: "assigned" });
      await signIn(ownerBPage, ownerB.email, password, `/owner/approvals/${revisedB.id}`);
      await expect(ownerBPage.getByText("$1,250.00", { exact: true }).first()).toBeVisible();
      const responseB = waitForPost(ownerBPage, `/api/v1/owner-approvals/${revisedB.id}/decision`);
      await ownerBPage.getByRole("button", { name: "Approve", exact: true }).click();
      expect(await (await responseB).json()).toMatchObject({ decision: "approved", workOrderApprovalStatus: "approved", workOrderStatus: "assigned" });
      await operatorPage.reload();
      await expect(operatorPage.getByText(/Owner approval approved/i).first()).toBeVisible();
      expect(exactApproval(owners[0].ownerEntityId, 1)).toEqual(rejected);
      expect(approvals().map(({ status }) => status).sort()).toEqual(["approved", "approved", "canceled", "rejected"]);
      expect(read(`select jsonb_build_object('status',status,'estimate',estimated_cost_minor,'actual',actual_cost_minor,
        'approval',owner_approval_status,'started',started_at) from public.work_orders where id=${order};`)).toEqual({
        status: "assigned", estimate: 125000, actual: null, approval: "approved", started: null,
      });
      expect(journal()).toEqual(before);
      expect(command(predecessor, `get_operator_maintenance_detail(${org},${quote(seeded.requestId)})`).items[0].workOrder.cost).toBeNull();
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
