import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";
import { prepareProfessionalFirstCycle } from "./validate-professional-first-cycle-accounting.mjs";
import { measureConcurrentPortfolioWork } from "./measure-professional-portfolio-concurrency.mjs";
import { prepareProfessionalPortfolio, publishedProUnitLimit, propertyCount, chargeBatchLimit } from "./professional-portfolio-fixture.mjs";

const sql = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const database = "crecy_professional_fixture";
const args = process.argv.slice(2);
const competingWorkspaces = args.length === 1 && args[0] === "--competing-workspaces";
if (args.length && !competingWorkspaces && (args.length !== 2 || args[0] !== "--benchmark" || !["500", "1000"].includes(args[1]))) {
  throw new Error("Usage: node scripts/validate-professional-portfolio-postgres.mjs [--benchmark 500|1000 | --competing-workspaces]");
}
const unitCount = args.length === 2 ? Number(args[1]) : publishedProUnitLimit;

function insertMaintenanceHistory(execute, organization) {
  // One overdue and one historical request per unit exercise scoped reads with timestamp ties.
  execute(`insert into public.maintenance_requests(organization_id,property_id,unit_id,tenancy_id,public_reference,
      category,title,description,status,created_at,target_at,closed_at)
    select t.organization_id,t.property_id,t.unit_id,t.id,t.id::text||'-'||fixture.status,
      'plumbing','Synthetic benchmark repair','Synthetic maintenance register fixture',fixture.status,
      fixture.created_at,fixture.target_at,fixture.closed_at
    from public.tenancies t cross join (values
      ('new'::public.maintenance_status,now()-interval '30 days',now()-interval '1 day',null::timestamptz),
      ('closed'::public.maintenance_status,now()-interval '2 days',null::timestamptz,now()-interval '1 day')
    ) fixture(status,created_at,target_at,closed_at)
    where t.organization_id=${organization};`);
}

function scopeForMeasurement(portfolio) {
  return { organization: sql(portfolio.organizationId), book: sql(portfolio.entity.accountingBookId),
    property: sql(portfolio.properties[0]), owner: sql(portfolio.owners[0]),
    manager: portfolio.manager, admin: portfolio.admin, fixtureDate: sql(portfolio.fixtureDate),
    periodEnd: sql(portfolio.periodEnd), schedules: portfolio.schedules.map(sql),
    unitsPerProperty: portfolio.unitsPerProperty, rentMinor: portfolio.rentMinor };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", "create database " + database);
  const migrationManifest = replayCurrentSchema(psql, database);
  const execute = (statement) => psql(database, statement, { script: true });
  const asUser = (userId, statement) => execute(
    `set role authenticated; set request.jwt.claim.sub=${sql(userId)}; set request.jwt.claim.aal='aal2'; ${statement}`,
  );
  const asService = (statement) => execute(`set role service_role; ${statement}`);

  const portfolio = await prepareProfessionalPortfolio({ execute, asUser, asService, unitCount });
  const connectToFixture = () => connect(database);
  const pageSize = 25;
  if (competingWorkspaces) {
    const competingUnitCount = 10;
    const competingPortfolio = await prepareProfessionalPortfolio({ execute, asUser, asService,
      unitCount: competingUnitCount, fixtureKey: "competing-workspace" });
    assert.equal(portfolio.entitlementOverride, null);
    assert.equal(competingPortfolio.entitlementOverride, null);
    const primary = scopeForMeasurement(portfolio);
    const competing = scopeForMeasurement(competingPortfolio);
    insertMaintenanceHistory(execute, primary.organization);
    insertMaintenanceHistory(execute, competing.organization);
    const contention = await measureConcurrentPortfolioWork({ connect: connectToFixture, execute, asUser, ...primary,
      chargeBatchLimit, unitCount, pageSize, competing });
    const providerCounters = JSON.parse(execute(`select jsonb_build_object(
      'stripeConnections',(select count(*) from public.provider_connections),
      'stripePaymentWebhooks',(select count(*) from private.provider_webhook_events),
      'platformBillingWebhooks',(select count(*) from private.platform_billing_events),
      'resendEvents',(select count(*) from private.resend_notification_events),
      'notificationDeliveries',(select count(*) from private.notification_deliveries));`));
    assert.ok(Object.values(providerCounters).every(count => count === 0));
    console.log(JSON.stringify({ postgres, migrationManifest, primaryUnits: unitCount, competingUnits: competingUnitCount,
      publishedProUnitLimit, entitlementOverride: false, ...contention, providerCounters, providerCalls: 0,
      timingScope: "Synthetic PostgreSQL sessions on a shared local executor" }));
    return;
  }
  const { admin, manager, ownerUsers, organizationId, entity, properties, owners, chargeBatches,
    entitlementOverride, unitsPerProperty, fixtureDate, periodEnd, localDay, openingMinor, rentMinor, importMs, generateMs } = portfolio;
  const org = sql(organizationId);
  const book = sql(entity.accountingBookId);

  const firstCycle = await prepareProfessionalFirstCycle({ execute, asUser, asService, admin, manager, organizationId,
    accountingBookId: entity.accountingBookId, operatingEntityId: entity.operatingEntityId, propertyId: properties[0],
    ownerId: owners[0], ownerUser: ownerUsers[0], otherOwnerUser: ownerUsers[1], periodStart: fixtureDate, periodEnd, localDay });
  const statementsStarted = performance.now();
  let statementRent = 0;
  let firstStatement;
  for (const [index, propertyId] of properties.entries()) {
    const ownerIndex = index % owners.length;
    const parameters = [org, book, sql(owners[ownerIndex]), sql(propertyId), sql(fixtureDate), sql(periodEnd)].join(",");
    const draft = JSON.parse(asUser(admin, `select public.get_owner_statement_draft(${parameters});`));
    statementRent += draft.incomeMinor;
    const finalized = JSON.parse(asUser(admin, `select public.finalize_owner_statement(${parameters},
      ${sql(draft.sha256Hex)},${sql("benchmark-finalize-" + index)});`));
    assert.equal(finalized.versionNumber, 1);
    if (index === 0) firstStatement = finalized;
  }
  const statementsMs = Math.round(performance.now() - statementsStarted);
  assert.equal(statementRent, rentMinor);
  const firstCycleAccounting = await firstCycle.recordExternalRemittance(firstStatement);
  const unbalanced = Number(execute(`select count(*) from (
    select journal_transaction_id from public.journal_entries where organization_id=${org}
    group by journal_transaction_id having sum(debit_minor)<>sum(credit_minor)) mismatch;`));
  assert.equal(unbalanced, 0);
  const ownerVisible = Number(asUser(ownerUsers[0], "select count(*) from reporting.owner_statement_snapshots;"));
  assert.equal(ownerVisible, 2, "Owner statement projection crossed an ownership boundary.");
  insertMaintenanceHistory(execute, org);
  const startedQueue = performance.now();
  const allProperties = JSON.parse(asUser(admin,
    `select public.get_operator_maintenance_page(${org},'open',null,${pageSize});`));
  const portfolioFirstPageMs = Math.round(performance.now() - startedQueue);
  assert.equal(allProperties.summary.open, unitCount);
  assert.equal(allProperties.summary.history, unitCount + 1);
  assert.equal(allProperties.summary.overdue, unitCount);
  const scopedRequestIds = [];
  const pageTimings = [];
  let after = null;
  do {
    const startedPage = performance.now();
    const page = JSON.parse(asUser(manager,
      `select public.get_operator_maintenance_page(${org},'open',${after ? sql(after) : 'null'},${pageSize});`));
    pageTimings.push(performance.now() - startedPage);
    assert.equal(page.summary.open, unitsPerProperty);
    assert.equal(page.summary.history, unitsPerProperty + 1);
    assert.equal(page.summary.overdue, unitsPerProperty);
    scopedRequestIds.push(...page.items.map((item) => item.maintenanceRequestId));
    after = page.nextId;
  } while (after && scopedRequestIds.length <= unitsPerProperty);
  assert.equal(scopedRequestIds.length, unitsPerProperty);
  assert.equal(new Set(scopedRequestIds).size, unitsPerProperty);
  const exact = JSON.parse(asUser(manager,
    `select public.get_operator_maintenance_detail(${org},${sql(scopedRequestIds.at(-1))});`));
  assert.equal(exact.items[0].maintenanceRequestId, scopedRequestIds.at(-1));
  const otherPropertyRequest = execute(`select id from public.maintenance_requests
    where organization_id=${org} and property_id=${sql(properties[1])} order by id limit 1;`);
  const denied = JSON.parse(asUser(manager,
    `select public.get_operator_maintenance_detail(${org},${sql(otherPropertyRequest)});`));
  assert.deepEqual(denied.items, [], "The manager reached maintenance outside the assigned property.");
  const sortedPageTimings = pageTimings.toSorted((left, right) => left - right);
  const pageTiming = (quantile) => Math.round(sortedPageTimings[Math.ceil(quantile * sortedPageTimings.length) - 1]);

  const concurrentWork = entitlementOverride ? await measureConcurrentPortfolioWork({
    connect: connectToFixture, execute, asUser, ...scopeForMeasurement(portfolio), chargeBatchLimit, unitCount, pageSize,
  }) : null;

  console.log(JSON.stringify({
    postgres, migrationManifest, properties: propertyCount, owners: owners.length, units: unitCount,
    ...(entitlementOverride ? {} : { proUnits: unitCount }), publishedProUnitLimit, entitlementOverride,
    periodStart: fixtureDate, periodEnd, openingMinor, rentMinor, rentBatches: chargeBatches.map((batch) => batch.count),
    finalizedStatements: propertyCount, unbalancedJournals: unbalanced, firstCycleAccounting,
    maintenance: { portfolioOpen: unitCount, portfolioHistory: allProperties.summary.history, scopedOpen: scopedRequestIds.length,
      crossPropertyDetailDenied: true, pageSamples: pageTimings.length },
    syntheticTimingMs: { import: importMs, generation: generateMs, statements: statementsMs, maintenancePortfolioFirstPage: portfolioFirstPageMs,
      maintenanceScopedPageP50: pageTiming(0.5), maintenanceScopedPageP95: pageTiming(0.95) },
    ...(concurrentWork ? { concurrentWork } : {}),
    timingScope: "Local wall time including PostgreSQL client invocation",
    excluded: [...(concurrentWork ? [] : ["concurrent workers and staff", "lock waits"]), "browser and API timing", "worker fairness", "provider calls and costs",
      "scanner delivery", "live provider settlement and bank evidence", "management fee policy", "commercial capacity certification"],
  }));
});
