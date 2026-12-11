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
