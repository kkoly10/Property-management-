import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

const sql = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const json = (value) => sql(JSON.stringify(value)) + "::jsonb";

export const publishedProUnitLimit = 150;
export const propertyCount = 5;
export const chargeBatchLimit = 500;

export function insertMaintenanceHistory(execute, organization) {
  // Timestamp ties exercise the stable request order with one open and one historical row per unit.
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

export function scopeForMeasurement(portfolio) {
  return { organization: sql(portfolio.organizationId), book: sql(portfolio.entity.accountingBookId),
    property: sql(portfolio.properties[0]), owner: sql(portfolio.owners[0]),
    manager: portfolio.manager, admin: portfolio.admin, fixtureDate: sql(portfolio.fixtureDate),
    periodEnd: sql(portfolio.periodEnd), schedules: portfolio.schedules.map(sql),
    unitsPerProperty: portfolio.unitsPerProperty, rentMinor: portfolio.rentMinor };
}

const mapping = {
  propertyName: "Property", propertyType: "Type", addressLine1: "Address", locality: "City", subdivisionCode: "State",
  postalCode: "Postal", countryCode: "Country", timeZone: "TZ", unitCode: "Unit", unitType: "UnitType", bedrooms: "Beds",
  bathrooms: "Baths", squareFeet: "Sqft", primaryFirstName: "First", primaryLastName: "Last", primaryEmail: "Email",
  leaseStartDate: "Start", rentAmountMinor: "Rent", rentFrequency: "Freq", currencyCode: "Currency", openingBalanceMinor: "Opening",
};

/**
 * @param {{
 *   execute: (statement: string) => string,
 *   asUser: (userId: string, statement: string) => string,
 *   asService: (statement: string) => string,
 *   unitCount?: number,
 *   fixtureKey?: string,
 *   authenticatedUsers?: string[],
 *   prepareImportSource?: (context: { organizationId: string, admin: string, rows: Record<string, string>[] })
 *     => Promise<{ documentId: string, versionId: string }>,
 * }} options
 */
export async function prepareProfessionalPortfolio({ execute, asUser, asService, unitCount = publishedProUnitLimit,
  authenticatedUsers, fixtureKey, prepareImportSource }) {
  const suffix = fixtureKey ? `-${fixtureKey}` : "";
  // Use the property's local month so the work order's authoritative posting
  // date falls in the same period as the first imported rent cycle.
  const [fixtureDate, periodEnd, localDay] = execute(`select date_trunc('month',local_now)::date,
    (date_trunc('month',local_now)+interval '1 month - 1 day')::date,local_now::date
    from (select now() at time zone 'America/New_York' as local_now) fixture;`).split("|");
  const [admin, manager, ...ownerUsers] = authenticatedUsers ?? Array.from({ length: 5 }, () => randomUUID());
  assert.equal(ownerUsers.length, 3);
  if (!authenticatedUsers) {
    execute(`insert into auth.users(id,email) values ${[admin, manager, ...ownerUsers]
      .map((id) => `(${sql(id)},${sql(id + "@example.invalid")})`).join(",")};`);
  }

  const organizationId = JSON.parse(asService(`select public.create_organization_as_actor(
    ${sql(admin)},'Professional benchmark',${sql(`professional-benchmark${suffix}`)},'property_manager','US','en-US','America/New_York',
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef','benchmark-create-org');`)).organizationId;
  const org = sql(organizationId);
  // The baseline uses published Pro capacity. The larger runs change only this disposable cluster.
  execute(`update public.organization_subscriptions set plan_code='pro',status='active' where organization_id=${org};`);
  const approvedLimit = Number(execute("select limit_value from public.plan_entitlements where plan_code='pro' and feature_code='core.unit';"));
  assert.equal(approvedLimit, publishedProUnitLimit);
  const entitlementOverride = unitCount > publishedProUnitLimit ? {
    scope: "disposable PostgreSQL fixture only", plan: "pro", feature: "core.unit",
    publishedLimit: approvedLimit, fixtureLimit: unitCount,
  } : null;
  if (entitlementOverride) {
    const limit = Number(execute(`update public.plan_entitlements set limit_value=${unitCount}
      where plan_code='pro' and feature_code='core.unit' returning limit_value;`));
    assert.equal(limit, unitCount);
  }
  const entity = JSON.parse(asUser(admin, `select public.create_operating_entity_and_book(
    ${org},'Benchmark LLC','Benchmark','US','company','USD','Operating book','benchmark-create-book');`));
  const unitsPerProperty = unitCount / propertyCount;
  const rows = Array.from({ length: unitCount }, (_, index) => {
    const property = Math.floor(index / unitsPerProperty) + 1;
    const unit = index + 1;
    return {
      Property: `Benchmark ${property}`, Type: "multifamily", Address: `${property} Benchmark Avenue`, City: "Richmond",
      State: "VA", Postal: "23220", Country: "US", TZ: "America/New_York", Unit: String(unit), UnitType: "Apartment",
      Beds: "2", Baths: "1", Sqft: "800", First: "Synthetic", Last: `Occupant ${unit}`, Email: `unit${unit}@example.invalid`,
      Start: fixtureDate, Rent: String(100000 + unit), Freq: "monthly", Currency: "USD", Opening: unit % 3 === 0 ? "5000" : "0",
    };
  });
  const openingBalanceCount = rows.filter((row) => Number(row.Opening) > 0).length;
  const expectedRentMinor = rows.reduce((total, row) => total + Number(row.Rent), 0);
  const expectedOpeningMinor = rows.reduce((total, row) => total + Number(row.Opening), 0);
  let source;
  if (prepareImportSource) {
    source = await prepareImportSource({ organizationId, admin, rows });
  } else {
    source = { documentId: randomUUID(), versionId: randomUUID() };
    const fixtureDigest = createHash("sha256").update(JSON.stringify(rows)).digest("hex");
    const filename = "synthetic-portfolio.csv";
    const storagePath = `organizations/${organizationId}/synthetic-imports/${source.versionId}/${filename}`;
    execute(`insert into public.documents(id,organization_id,document_type,title,created_by)
      values (${sql(source.documentId)},${org},'portfolio_import',${sql(`Synthetic ${unitCount}-unit portfolio`)},${sql(admin)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
      values (${sql(source.versionId)},${org},${sql(source.documentId)},1,'private-documents',${sql(storagePath)},'text/csv',512,
        ${sql(fixtureDigest)},${sql(filename)},${sql(admin)},'clean');`);
  }
  const start = performance.now();
  const jobId = JSON.parse(asUser(admin, `select public.create_import_job(${org},'combined',${sql(source.documentId)},${sql(source.versionId)},
    ${json(Object.keys(rows[0]))},${json(rows)},'benchmark-create-import');`)).importJobId;
  const validation = JSON.parse(asUser(admin, `select public.validate_combined_import(
    ${sql(jobId)},${json(mapping)},'{"dedupeMode":"strict","dateLocale":"en-US"}'::jsonb);`));
  assert.equal(validation.status, "ready", JSON.stringify(validation.totals));
  assert.equal(validation.totals.newUnits, unitCount);
  const noRecords = Number(execute(`select count(*) from public.units where organization_id=${org};`));
  assert.equal(noRecords, 0, "Validation prematurely wrote operational records.");
  const commitSql = `select public.commit_combined_import(${sql(jobId)},${sql(validation.validationHash)});`;
  const imported = JSON.parse(asUser(admin, commitSql));
  const importMs = Math.round(performance.now() - start);
  assert.equal(imported.status, "completed", JSON.stringify(imported));
  assert.equal(imported.committed.units, unitCount);
  assert.equal(imported.committed.tenancies, unitCount);
  assert.equal(imported.committed.openingBalances, openingBalanceCount);
  assert.equal(JSON.parse(asUser(admin, commitSql)).reportDocumentId, imported.reportDocumentId);

  const properties = JSON.parse(execute(`select jsonb_agg(id order by name) from public.properties where organization_id=${org};`));
  assert.equal(properties.length, propertyCount);
  const owners = ownerUsers.map((_userId, index) => JSON.parse(asUser(admin, `select public.create_owner_entity(
    ${org},${sql("Synthetic Owner " + index)},'company',null,null,${sql("benchmark-create-owner-" + index)});`)).ownerEntityId);
  const assignOwners = owners.map((ownerId, index) =>
    `(${sql(ownerUsers[index])},${org},'owner_entity',${sql(ownerId)},'active')`);
  const managerMembership = sql(randomUUID());
  execute(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status) values ${assignOwners.join(",")};
    insert into public.organization_memberships(id,organization_id,user_id,role_code,status)
      values (${managerMembership},${org},${sql(manager)},'property_manager','active');
    insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values (${org},${managerMembership},${sql(properties[0])});`);
  for (const [index, propertyId] of properties.entries()) {
    asUser(admin, `select public.create_ownership_interest(${org},${sql(propertyId)},${sql(owners[index % owners.length])},1,
      ${sql(fixtureDate)},null,${sql("benchmark-ownership-" + index)});`);
  }
  const scopedPropertyCount = Number(asUser(manager, `select count(*) from public.properties where organization_id=${org};`));
  assert.equal(scopedPropertyCount, 1, "The assigned property manager saw other properties.");

  const schedules = JSON.parse(execute(`select jsonb_agg(id order by id) from public.charge_schedules where organization_id=${org};`));
  assert.equal(schedules.length, unitCount);
  const chargeBatches = [];
  for (let offset = 0; offset < schedules.length; offset += chargeBatchLimit) {
    const ids = schedules.slice(offset, offset + chargeBatchLimit);
    const runId = sql(`benchmark-${unitCount}-rent-${chargeBatches.length + 1}${suffix}`);
    const idArray = `array[${ids.map(sql).join(",")}]::uuid[]`;
    chargeBatches.push({ count: ids.length, command: `select public.generate_recurring_charges(${sql(fixtureDate)},${idArray},${runId});` });
  }
  const generationStarted = performance.now();
  for (const batch of chargeBatches) {
    const generated = JSON.parse(asService(batch.command));
    assert.equal(generated.generatedCount, batch.count);
  }
  const generateMs = Math.round(performance.now() - generationStarted);
  for (const batch of chargeBatches) assert.equal(JSON.parse(asService(batch.command)).replayed, true);
  const rentMinor = Number(execute(`select sum(amount_minor) from public.charges where organization_id=${org} and charge_type='rent';`));
  assert.equal(rentMinor, expectedRentMinor);
  const openingMinor = Number(execute(`select sum(je.debit_minor) from public.journal_entries je
    join public.journal_transactions jt on jt.id=je.journal_transaction_id join public.ledger_accounts la on la.id=je.ledger_account_id
    where jt.organization_id=${org} and jt.transaction_type='opening_balance' and la.account_code='1100';`));
  assert.equal(openingMinor, expectedOpeningMinor);
  return {
    admin, manager, ownerUsers, organizationId, entity, properties, owners, schedules, chargeBatches,
    entitlementOverride, unitsPerProperty, fixtureDate, periodEnd, localDay, openingMinor,
    rentMinor, importMs, generateMs, source, importJobId: jobId,
  };
}
