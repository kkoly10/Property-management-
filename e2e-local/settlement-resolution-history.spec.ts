import { createHash } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { createSettlementHistoryForeignWorkspace, seedSettlementResolutionHistory } from "../scripts/settlement-resolution-history-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const payments = "/app/payments";
const history = (batch: string) => `${payments}/settlements/${batch}/history`;
const historyRows = (page: Page) => page.getByRole("list", { name: "Recorded exception resolutions" }).getByRole("listitem");
const historyLink = (page: Page) => page.getByRole("link", { name: "Resolution history for SET-HISTORY", exact: true });

test("finance recovers older closed settlement exceptions without changing the payout state", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3281");
  const fixture = await prepareLocalMaintenance();
  const { sql, read, admin, predecessor, resident, previousStaff, org, password } = fixture;
  const counters = () => read<Record<string, number>>(`select jsonb_build_object(
    'connections',(select count(*) from public.provider_connections),
    'settlementBatches',(select count(*) from public.settlement_batches),
    'rentPaymentAttempts',(select count(*) from public.payment_attempts),
    'providerWebhooks',(select count(*) from private.provider_webhook_events),
    'billingEvents',(select count(*) from private.platform_billing_events),
    'mailEvents',(select count(*) from private.resend_notification_events),
    'mailDeliveries',(select count(*) from private.notification_deliveries));`);
  const priorCounters = counters();
  const { settlement, earlier, foreign, state } = seedSettlementResolutionHistory(fixture);
  sql(`update public.organization_memberships set role_code='accountant' where id=${quote(previousStaff.membershipId)};`);
  createSettlementHistoryForeignWorkspace(fixture, resident);
  const fixtureCounters = counters();
  expect(fixtureCounters).toEqual({ ...priorCounters, connections: priorCounters.connections + 1, settlementBatches: priorCounters.settlementBatches + 2 });
  const before = state();
  const oldestAmount = Number(sql(`select actual_minor from public.reconciliation_exceptions
    where organization_id=${org} and settlement_batch_id=${quote(settlement)} and id=${quote(earlier.at(-1))};`));
  expect(oldestAmount).toBeGreaterThan(0);
  const oldestDisplay = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(oldestAmount / 100);
  const exactHistory = history(settlement);

  await signIn(page, admin.email, password, payments);
  await expect(historyLink(page)).toHaveAttribute("href", exactHistory);
  await historyLink(page).click();
  await expect(page).toHaveURL(exactHistory);
  await expect(page.getByRole("heading", { name: "Resolution history", exact: true })).toBeVisible();
  await expect(page.getByText("SET-HISTORY", { exact: true })).toBeVisible();
  await expect(page.getByText("unreconciled", { exact: true })).toBeVisible();
  await expect(historyRows(page)).toHaveCount(20);
  await expect(historyRows(page).first().getByText("Resolved", { exact: true })).toBeVisible();
  await expect(historyRows(page).first().getByText("Recorded $0.00", { exact: true })).toBeVisible();
  await expect(historyRows(page).first().getByText("Expected $490.00", { exact: true })).toBeVisible();
  await expect(page.getByText("Synthetic status evidence", { exact: true })).toHaveCount(0);

  await page.getByRole("link", { name: "Next page", exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === exactHistory
    && url.searchParams.get("after") === `settlement-resolutions.${earlier[17]}`);
  await expect(historyRows(page)).toHaveCount(6);
  await expect(historyRows(page).last().getByText("Waived", { exact: true })).toBeVisible();
  await expect(historyRows(page).last().getByText(`Recorded ${oldestDisplay}`, { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Next page", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "First page", exact: true }).click();
  await expect(historyRows(page)).toHaveCount(20);
  await page.goto(`${exactHistory}?after=settlement-resolutions.${foreign}`);
  await expect(page.getByText("Resolution page unavailable", { exact: true })).toBeVisible();
  await expect(historyRows(page)).toHaveCount(0);
  await page.getByRole("link", { name: "Start from the first page", exact: true }).click();
  await expect(historyRows(page)).toHaveCount(20);

  for (const who of [predecessor, resident]) {
    const context = await browser.newContext({ baseURL });
    try {
      const denied = await context.newPage();
      await signIn(denied, who.email, password, payments);
      await expect(historyLink(denied)).toHaveCount(0);
      await denied.goto(exactHistory);
      await expect(denied.getByText("This page could not be found.", { exact: true })).toBeVisible();
      await expect(denied.getByText("SET-HISTORY", { exact: true })).toHaveCount(0);
      await expect(historyRows(denied)).toHaveCount(0);
    } finally {
      await context.close();
    }
  }

  expect(state()).toBe(before);
  expect(counters()).toEqual(fixtureCounters);
  expect(sql(`select count(*) from public.settlement_batches where organization_id=${org} and id=${quote(settlement)}
    and reconciliation_status='unreconciled' and journal_transaction_id is null;`)).toBe("1");
  await testInfo.attach("settlement-resolution-history-evidence.json", { contentType: "application/json", body: JSON.stringify({
    postgresVersion: sql("show server_version;"), pageSizes: [20, 6], retainedStatus: "unreconciled",
    expectedMinor: 49000, zeroActualMinor: 0, exactOlderActualMinor: oldestAmount, currency: "USD",
    actualScopedAccountantAndOutsiderDenied: true, foreignCursorDenied: true, noSettlementPosting: true,
    financialReadbackSha256: createHash("sha256").update(before).digest("hex"),
    syntheticRows: { connection: 1, settlementBatches: 2 }, browserSideEffectCount: 0,
  }) });
});

test("finance recovers a committed resolution after losing the response", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3281");
  const fixture = await prepareLocalMaintenance();
  const { sql, read, admin, org, password } = fixture;
  const counters = () => read<Record<string, number>>(`select jsonb_build_object(
    'connections',(select count(*) from public.provider_connections),
    'settlementBatches',(select count(*) from public.settlement_batches),
    'rentPaymentAttempts',(select count(*) from public.payment_attempts),
    'providerWebhooks',(select count(*) from private.provider_webhook_events),
    'billingEvents',(select count(*) from private.platform_billing_events),
    'mailEvents',(select count(*) from private.resend_notification_events),
    'mailDeliveries',(select count(*) from private.notification_deliveries));`);
  const baseline = counters();
  const { connection, settlement, other, earlier, waived, resolved, foreign, stillOpen } = seedSettlementResolutionHistory(fixture);
  const batches = [settlement, other].map(quote).join(", ");
  const exceptionIds = [...earlier, waived, resolved, foreign, stillOpen];
  const endpoint = `/api/v1/reconciliation-exceptions/${stillOpen}/resolution`;
  const evidence = "Reviewed the settlement records and retained this exception disposition.";

  const outsideResolution = () => sql(`select jsonb_build_object(
    'otherBatch',(select to_jsonb(b) from public.settlement_batches b where b.id=${quote(settlement)}),
    'otherExceptions',(select jsonb_agg(to_jsonb(e) order by e.id) from public.reconciliation_exceptions e where e.settlement_batch_id=${quote(settlement)}),
    'journals',(select jsonb_agg(to_jsonb(j) order by j.id) from public.journal_transactions j where j.organization_id=${org}));`);
  const readResolution = () => read<{
    status: string; evidence: string | null; actor: string | null; batchStatus: string; journal: string | null;
    audits: number; events: number; completedReceipts: number;
  }>(`select jsonb_build_object(
    'status',e.status,'evidence',e.resolution_evidence,'actor',e.resolved_by,
    'batchStatus',b.reconciliation_status,'journal',b.journal_transaction_id,
    'audits',(select count(*) from audit.audit_events a where a.organization_id=${org} and a.resource_id=e.id and a.action_code='reconciliation.exception_resolved'),
    'events',(select count(*) from private.outbox_events o where o.organization_id=${org} and o.aggregate_id=e.id and o.event_type='reconciliation.exception_resolved'),
    'completedReceipts',(select count(*) from private.idempotency_records r where r.organization_id=${org} and r.resource_id=e.id
      and r.actor_user_id=${quote(admin.id)} and r.route='ResolveReconciliationException' and r.state='completed'))
    from public.reconciliation_exceptions e join public.settlement_batches b on b.id=e.settlement_batch_id
    where e.id=${quote(stillOpen)} and b.id=${quote(other)} and e.organization_id=${org};`);
  let committed: ReturnType<typeof readResolution>;
  try {
    expect(counters()).toEqual({ ...baseline, connections: baseline.connections + 1, settlementBatches: baseline.settlementBatches + 2 });
    const untouched = outsideResolution();
    expect(readResolution()).toMatchObject({ status: "open", batchStatus: "exception", audits: 0, events: 0, completedReceipts: 0 });

    await signIn(page, admin.email, password, payments);
    const queue = page.locator("#open-reconciliation-exceptions");
    const note = queue.getByLabel("Resolution note");
    await note.fill(`  ${evidence}  `);
    const attempts: { key: string; actor: string; body: string | null; status: number; receipt: unknown }[] = [];
    await page.route(`**${endpoint}`, async (route) => {
      const request = route.request();
      const response = await route.fetch();
      attempts.push({
        key: request.headers()["idempotency-key"], actor: request.headers()["x-crecy-expected-actor-id"],
        body: request.postData(), status: response.status(), receipt: await response.json(),
      });
      if (attempts.length === 1 && response.ok()) {
        await route.fulfill({ status: 502, json: { error: "Synthetic gateway lost the committed response." } });
      } else {
        await route.fulfill({ response });
      }
    });

    await queue.getByRole("button", { name: "Resolve", exact: true }).click();
    await expect(queue.getByText("Resolution outcome unconfirmed", { exact: true })).toBeVisible();
    await expect(queue.getByText("Resolution rejected", { exact: true })).toHaveCount(0);
    await expect(note).toBeDisabled();
    for (const action of ["Resolve", "Waive", "Escalate"]) {
      await expect(queue.getByRole("button", { name: action, exact: true })).toBeDisabled();
    }
    expect(attempts).toHaveLength(1);
    const [first] = attempts;
    expect(first.key).toMatch(/^[\da-f-]{36}$/);
    expect(first.actor).toBe(admin.id);
    expect(JSON.parse(first.body!)).toEqual({ organizationId: org.slice(1, -1), resolution: "resolved", evidence });
    expect(first.status).toBe(200);
    expect(first.receipt).toMatchObject({ reconciliationExceptionId: stillOpen, settlementBatchId: other,
      status: "resolved", resolution: "resolved", batchCleared: true });
    committed = readResolution();
    expect(committed).toEqual({ status: "resolved", evidence, actor: admin.id, batchStatus: "unreconciled",
      journal: null, audits: 1, events: 1, completedReceipts: 1 });

    await queue.getByRole("button", { name: "Retry the same resolution", exact: true }).click();
    await expect(queue.getByText("Resolved", { exact: true })).toBeVisible();
    expect(attempts).toEqual([first, first]);
    const recoveredHistory = queue.getByRole("link", { name: "View settlement resolution history", exact: true });
    await expect(recoveredHistory).toHaveAttribute("href", history(other));
    await recoveredHistory.click();
    await expect(page).toHaveURL(history(other));
    await expect(page.getByText("SET-OTHER", { exact: true })).toBeVisible();
    await expect(page.getByText("unreconciled", { exact: true })).toBeVisible();
    await expect(historyRows(page)).toHaveCount(2);
    await expect(historyRows(page).filter({ hasText: "missing settlement" }).getByText("Resolved", { exact: true })).toBeVisible();
    expect(readResolution()).toEqual(committed);
    expect(outsideResolution()).toBe(untouched);
  } finally {
    sql(`do $cleanup$
      declare deleted integer;
      begin
        perform 1 from public.provider_connections c
        where c.id=${quote(connection)} and c.organization_id=${org} and c.provider_code='stripe'
          and starts_with(c.provider_account_id,'acct_ResolutionHistory') for update;
        if not found then raise exception 'Synthetic settlement connection unavailable for cleanup'; end if;

        delete from public.reconciliation_exceptions e using public.settlement_batches b
        where e.id in (${exceptionIds.map(quote).join(", ")}) and e.organization_id=${org}
          and e.settlement_batch_id=b.id and b.organization_id=${org}
          and b.id in (${batches}) and b.provider_connection_id=${quote(connection)}
          and e.payment_id is null and e.settlement_item_id is null;
        get diagnostics deleted = row_count;
        if deleted<>${exceptionIds.length} then raise exception 'Unexpected synthetic settlement exception count'; end if;

        delete from public.settlement_batches b where b.organization_id=${org} and b.id in (${batches})
          and b.provider_connection_id=${quote(connection)} and b.journal_transaction_id is null
          and b.provider_settlement_id in ('po_SyntheticHistory','po_SyntheticOther');
        get diagnostics deleted = row_count;
        if deleted<>2 then raise exception 'Unexpected synthetic settlement batch count'; end if;

        delete from public.provider_connections c where c.id=${quote(connection)} and c.organization_id=${org}
          and c.provider_code='stripe' and starts_with(c.provider_account_id,'acct_ResolutionHistory');
        if not found then raise exception 'Synthetic settlement connection was not removed'; end if;
      end;
    $cleanup$;`);
    expect(counters()).toEqual(baseline);
  }

  await testInfo.attach("settlement-resolution-retry-evidence.json", { contentType: "application/json", body: JSON.stringify({
    postgresVersion: sql("show server_version;"), lostResponseStatus: 502, exactRetry: true,
    batchStatus: committed.batchStatus, settlementJournal: committed.journal, auditEvents: committed.audits,
    outboxEvents: committed.events, durableReceipts: committed.completedReceipts, unrelatedReadbackUnchanged: true,
    providerBaselineRestored: true,
  }) });
});
