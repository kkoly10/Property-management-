import { performance } from "node:perf_hooks";
import { expect, test, type Page } from "@playwright/test";
import { measureConcurrentPortfolioWork } from "../scripts/measure-professional-portfolio-concurrency.mjs";
import { chargeBatchLimit, insertMaintenanceHistory, prepareProfessionalPortfolio, propertyCount,
  publishedProUnitLimit, scopeForMeasurement } from "../scripts/professional-portfolio-fixture.mjs";
import type { OwnerStatementDraftInput } from "../src/lib/validation/owner-statements";
import { localProfessionalPortfolio, professionalPortfolioOrigin, signInProfessionalOperator } from "./professional-portfolio-browser-fixture";

const samplesPerPhase = 8;
const pageSize = 25;
const maintenancePath = "/app/maintenance?view=open";
const portfolioSizes = [publishedProUnitLimit, 500, 1000];
const capacityPredicate = "where plan_code='pro' and feature_code='core.unit'";
const roundMs = (ms: number) => Math.round(ms * 100) / 100;

function summarize(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  return { samples: sorted.length, p50Ms: sorted[Math.ceil(sorted.length * 0.5) - 1], p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1] };
}

async function readDraft(page: Page, draft: OwnerStatementDraftInput) {
  // Run through the browser network stack with this page's real operator cookie session.
  return page.evaluate(async (body) => {
    const start = globalThis.performance.now();
    const response = await fetch("/api/v1/owner-statements/draft", {
      method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(15_000),
    });
    const bodyText = await response.text();
    const draftBody: unknown = JSON.parse(bodyText);
    const elapsedMs = globalThis.performance.now() - start;
    return { status: response.status, body: draftBody, elapsedMs, bodyBytes: new TextEncoder().encode(bodyText).byteLength };
  }, draft);
}

for (const units of portfolioSizes) {
  test(`measures scoped repair navigation and owner drafts during rent generation at ${units} units`, async ({ browser, baseURL }, testInfo) => {
    expect(baseURL).toBe(professionalPortfolioOrigin);
    const { execute, connect, asUser, asService, createActors } = localProfessionalPortfolio("CRECY_PROFESSIONAL_PERFORMANCE_E2E_DB_URL");
    const read = <T>(statement: string) => JSON.parse(execute(statement)) as T;
    const postgres = execute("show server_version;");
    expect(postgres).toMatch(/^17\./);
    const capacity = () => Number(execute(`select limit_value from public.plan_entitlements ${capacityPredicate};`));
    const providerCounters = () => read<Record<string, number>>(`select jsonb_build_object(
      'stripeConnections',(select count(*) from public.provider_connections),
      'stripePaymentWebhooks',(select count(*) from private.provider_webhook_events),
      'platformBillingWebhooks',(select count(*) from private.platform_billing_events),
      'resendEvents',(select count(*) from private.resend_notification_events),
      'notificationDeliveries',(select count(*) from private.notification_deliveries),
      'paymentAttempts',(select count(*) from public.payment_attempts));`);
    const providersBefore = providerCounters();
    const { nonce, password, actors } = await createActors(`portfolio-performance-${units}`);
    const portfolio = await test.step(`seed the ${units}-unit portfolio and restore the published Pro cap`, async () => {
      expect(capacity()).toBe(publishedProUnitLimit);
      try {
        return await prepareProfessionalPortfolio({ execute, asUser, asService, unitCount: units,
          fixtureKey: `perf-${units}-${nonce}`, authenticatedUsers: actors.map(({ id }) => id) });
      } finally {
        if (units > publishedProUnitLimit) {
          execute(`update public.plan_entitlements set limit_value=${publishedProUnitLimit} ${capacityPredicate};`);
        }
        expect(capacity()).toBe(publishedProUnitLimit);
      }
    });
    expect(portfolio.properties).toHaveLength(propertyCount);
    expect(portfolio.owners).toHaveLength(3);
    expect(portfolio.schedules).toHaveLength(units);

    const scope = scopeForMeasurement(portfolio);
    insertMaintenanceHistory(execute, scope.organization);
    const expectedRequestIds = read<string[]>(`select jsonb_agg(id order by created_at desc,id desc) from (
      select id,created_at from public.maintenance_requests
      where organization_id=${scope.organization} and property_id=${scope.property} and status='new'
      order by created_at desc,id desc limit ${pageSize}) exact_page;`);
    expect(expectedRequestIds).toHaveLength(pageSize);
    const draft = {
      organizationId: portfolio.organizationId, accountingBookId: portfolio.entity.accountingBookId,
      ownerEntityId: portfolio.owners[0], propertyId: portfolio.properties[0],
      periodStart: portfolio.fixtureDate, periodEnd: portfolio.periodEnd,
    } satisfies OwnerStatementDraftInput;
    const propertyUnits = units / propertyCount;
    // The first property owns units 1 through propertyUnits, each with rent 100000 + unit, and a 100% owner.
    const expectedIncomeMinor = 100000 * propertyUnits + (propertyUnits * (propertyUnits + 1)) / 2;
    const expected = { ...draft, currencyCode: "USD", incomeMinor: expectedIncomeMinor, netOwnerPositionMinor: expectedIncomeMinor,
      expenseMinor: 0, managementFeeMinor: 0, sourceTransactionCount: propertyUnits };

    const staffContext = await browser.newContext({ baseURL });
    const operatorContext = await browser.newContext({ baseURL });
    try {
      const [staff, operator] = await Promise.all([staffContext.newPage(), operatorContext.newPage()]);
      await Promise.all([
        signInProfessionalOperator(staff, actors[1].email, password, maintenancePath),
        signInProfessionalOperator(operator, actors[0].email, password, "/app/payments"),
      ]);
      expect(await readDraft(staff, draft)).toMatchObject({ status: 403,
        body: { error: "You need owner and finance management access for this property." } });
      let statementHash: string | undefined;

      async function measureRequestRegister() {
        const start = performance.now();
        const response = await staff.goto(maintenancePath, { waitUntil: "domcontentloaded" });
        const register = staff.getByRole("region", { name: "Maintenance requests" });
        await register.waitFor({ state: "visible" });
        const links = await register.locator("tbody tr td:first-child > a").evaluateAll((anchors) => anchors.map((anchor) => anchor.getAttribute("href")));
        const elapsedMs = roundMs(performance.now() - start);
        expect(response?.status()).toBe(200);
        expect(staff.url()).toBe(`${professionalPortfolioOrigin}${maintenancePath}`);
        expect(links).toEqual(expectedRequestIds.map((id) => `/app/maintenance/${id}`));
        return elapsedMs;
      }

      async function measureOwnerDraft() {
        const result = await readDraft(operator, draft);
        expect(result.status).toBe(200);
        expect(result.body).toMatchObject(expected);
        const { sha256Hex } = result.body as { sha256Hex: string };
        expect(sha256Hex).toMatch(/^[0-9a-f]{64}$/);
        statementHash ??= sha256Hex;
        expect(sha256Hex).toBe(statementHash);
        expect(result.bodyBytes).toBeGreaterThan(0);
        return { ownerDraftHttpMs: roundMs(result.elapsedMs), ownerDraftBodyBytes: result.bodyBytes };
      }

      const concurrency = await measureConcurrentPortfolioWork({ execute, connect, asUser, ...scope,
        chargeBatchLimit, unitCount: units, pageSize,
        async measureConnected() {
          const pairs = [];
          for (let i = 0; i < samplesPerPhase; i++) {
            const [repairNavigationMs, ownerDraft] = await Promise.all([measureRequestRegister(), measureOwnerDraft()]);
            pairs.push({ repairNavigationMs, ...ownerDraft });
          }
          return { pairs, repairNavigation: summarize(pairs.map((pair) => pair.repairNavigationMs)),
            ownerDraftHttp: summarize(pairs.map((pair) => pair.ownerDraftHttpMs)) };
        },
      });
      expect(concurrency.connected).toMatchObject({ lockObservedBeforeAndAfterReads: true,
        beforeRelease: { charges: 0, amountMinor: 0, scopedBalancedJournals: 0 },
        secondCycle: { charges: units, amountMinor: portfolio.rentMinor, scopedBalancedJournals: units } });
      expect(concurrency.observedLockWaitMs).toBeGreaterThan(0);
      expect(concurrency.unbalancedJournals).toBe(0);
      expect(capacity()).toBe(publishedProUnitLimit);
      const providersAfter = providerCounters();
      expect(providersAfter).toEqual(providersBefore);
      await testInfo.attach("professional-portfolio-performance", { contentType: "application/json", body: JSON.stringify({
        units, postgres, properties: propertyCount, scopedUnits: propertyUnits, scopedRequestIds: expectedRequestIds,
        heldScheduleId: portfolio.schedules[0], draft, expectedIncomeMinor, statementHash, scopedStaffDraftDenied: true,
        samplesPerPhase, publishedProUnitLimit, entitlementOverride: portfolio.entitlementOverride, restoredProUnitLimit: capacity(),
        importMs: portfolio.importMs, firstCycleRentMs: portfolio.generateMs, providerCounters: { before: providersBefore, after: providersAfter },
        concurrency,
      }) });
    } finally {
      await Promise.all([staffContext.close(), operatorContext.close()]);
    }
  });
}
