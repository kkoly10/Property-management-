import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { localSql, prepareLocalMaintenance, signIn } from "./maintenance-fixture";

test("owners reapprove a revised estimate while scoped staff hand off the repair", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3127");
  const { command, admin, predecessor, successor, previousStaff, nextStaff, property, ownerA, ownerB, owners,
    createOrder, episode, today, org, read, password, nonce, identities, databaseUrl } = await prepareLocalMaintenance({
    successorRole: "maintenance_coordinator",
  });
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
    browser.newContext({ baseURL, viewport: { width: 414, height: 896 } }),
  ]);
  const [operatorPage, ownerAPage, ownerBPage, successorPage] = await Promise.all(contexts.map((context) => context.newPage()));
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

    const revisedA = exactApproval(owners[0].ownerEntityId, 2);
    const revisedB = exactApproval(owners[1].ownerEntityId, 2);
    const exactPending = `/app/owner-approvals/${revisedB.id}`;
    const exactRejected = `/app/owner-approvals/${initialA.id}`;
    await test.step("the first owner approves their revised request independently", async () => {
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
    });

    await test.step("the replacement operator takes over with one current decision pending", async () => {
      await signIn(successorPage, successor.email, password, "/app/owner-approvals");
      await expect(successorPage.locator(`a[href="${exactPending}"]`)).toHaveCount(0);
      expect((await successorPage.goto(exactPending))?.status()).toBe(404);
      await operatorPage.goto(exactPending);
      await expect(operatorPage.getByText("Round 2 · Latest", { exact: true })).toBeVisible();
      const beforeHandoff = approvals();
      expect(command(admin, `replace_staff_property_scopes(${quote(nextStaff.membershipId)},array[${property}]::uuid[],
        ${nextStaff.version},'Cover the open estimate review',${quote(randomUUID())})`).propertyIds).toHaveLength(1);
      expect(command(admin, `revoke_staff_membership(${quote(previousStaff.membershipId)},${previousStaff.version},
        'Fixture property authority ended',${quote(randomUUID())})`).status).toBe("revoked");
      expect(read(`select to_json(role_code) from public.organization_memberships where id=${quote(nextStaff.membershipId)};`))
        .toBe("maintenance_coordinator");
      await operatorPage.reload();
      await expect(operatorPage.getByText("Round 2 · Latest", { exact: true })).toHaveCount(0);
      await successorPage.goto("/app/owner-approvals");
      await successorPage.locator(`a[href="${exactPending}"]`).click();
      await expect(successorPage.getByText("Round 2 · Latest", { exact: true })).toBeVisible();
      await expect(successorPage.getByText("$1,250.00", { exact: true })).toBeVisible();
      await expect(successorPage.getByRole("button", { name: /approve|reject/i })).toHaveCount(0);
      await successorPage.getByRole("link", { name: "Open maintenance request" }).click();
      await expect(successorPage.getByRole("heading", { name: "Latest review · Round 2" })).toBeVisible();
      await expect(successorPage.getByText("1 awaiting decision · 1 approved", { exact: true })).toBeVisible();
      await successorPage.locator(`a[href="${exactRejected}"]`).click();
      await expect(successorPage.getByText("Round 1 · Earlier round", { exact: true })).toBeVisible();
      await expect(successorPage.getByText("Choose the permitted replacement valve", { exact: true })).toBeVisible();
      await expect(successorPage.getByText("$1,400.00", { exact: true })).toBeVisible();
      expect(approvals()).toEqual(beforeHandoff);
      expect(journal()).toEqual(before);
    });

    await test.step("the second owner approves and the successor sees a resolved pre-work review", async () => {
      await signIn(ownerBPage, ownerB.email, password, `/owner/approvals/${revisedB.id}`);
      await expect(ownerBPage.getByText("$1,250.00", { exact: true }).first()).toBeVisible();
      const responseB = waitForPost(ownerBPage, `/api/v1/owner-approvals/${revisedB.id}/decision`);
      await ownerBPage.getByRole("button", { name: "Approve", exact: true }).click();
      expect(await (await responseB).json()).toMatchObject({ decision: "approved", workOrderApprovalStatus: "approved", workOrderStatus: "assigned" });
      await successorPage.getByRole("link", { name: "Open maintenance request" }).click();
      await expect(successorPage.getByText(/Owner approval approved/i).first()).toBeVisible();
      await expect(successorPage.getByText("2 approved", { exact: true })).toBeVisible();
      expect(exactApproval(owners[0].ownerEntityId, 1)).toEqual(rejected);
      expect(approvals().map(({ status }) => status).sort()).toEqual(["approved", "approved", "canceled", "rejected"]);
      expect(read(`select jsonb_build_object('status',status,'estimate',estimated_cost_minor,'actual',actual_cost_minor,
        'approval',owner_approval_status,'started',started_at) from public.work_orders where id=${order};`)).toEqual({
        status: "assigned", estimate: 125000, actual: null, approval: "approved", started: null,
      });
      expect(journal()).toEqual(before);
      expect(command(successor, `get_operator_maintenance_detail(${org},${quote(seeded.requestId)})`).items[0].workOrder.cost).toBeNull();
    });
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
