import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_operator_property_workspace";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const { sql, actor, command, org, book, property, admin, predecessor, successor, ownerA, resident,
    primaryProperty, separateProperty, episode: older } = prepareMaintenancePostgresFixture(psql, database, null,
    { successorRole: "maintenance_coordinator" });
  const key = () => quote(randomUUID());
  const json = (value) => `${quote(JSON.stringify(value))}::jsonb`;
  const earlyZone = "Etc/GMT+12";
  const lateZone = "Pacific/Kiritimati";
  sql(`update public.properties set time_zone=${quote(earlyZone)} where organization_id=${org} and id=${property};`);
  const dates = JSON.parse(sql(`select jsonb_build_object('early',early,'late',late,'originalStart',early-25,
    'currentEnd',early+7,'successorStart',early+15,'successorEnd',early+45)
    from (select (now() at time zone ${quote(earlyZone)})::date early,(now() at time zone ${quote(lateZone)})::date late) days;`));
  assert.ok(dates.early < dates.late);

  const unit = (code) => command(admin, `create_unit(${org},${property},null,${quote(code)},'Apartment',1,1,750,${key()})`).unitId;
  const pairedUnit = unit("A Continuing");
  const pendingPromotionUnit = unit("B Handover before start");
  const noShowUnit = unit("C No-show");
  const releasedUnit = unit("D Released");
  const returnedUnit = unit("E Returned early");
  const expiredUnit = unit("F Term ended");
  const expiredWithSuccessorUnit = unit("G Scheduled window ended with successor");
  const expiredAloneUnit = unit("H Scheduled window ended");
  const foreignUnit = command(admin, `create_unit(${org},${quote(separateProperty)},null,'Other','Apartment',1,1,750,${key()})`).unitId;

  function record(label, unitId, start, end, targetProperty = property) {
    const [documentId, versionId] = [randomUUID(), randomUUID()];
    const digest = createHash("sha256").update(label).digest("hex");
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
        values (${quote(documentId)},${org},${targetProperty},${quote(unitId)},'signed_lease',${quote(label)},${quote(admin.id)});
      insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
        values (${quote(versionId)},${org},${quote(documentId)},1,'private-documents',${quote(`fixtures/property-${versionId}.pdf`)},
          'application/pdf',128,${quote(digest)},'fixture.pdf',${quote(admin.id)},'clean');`);
    const household = { displayName: label, members: [{ firstName: "Synthetic", lastName: "Resident",
      primaryContact: true, financiallyResponsible: true }] };
    const lease = { source: "operator_supplied", startDate: start, endDate: end, rentAmountMinor: 110000,
      currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: documentId, signedDocumentVersionId: versionId };
    return command(admin, `activate_existing_lease(${org},${targetProperty},${quote(unitId)},${json(household)},${json(lease)},0,${quote(start)},${key()})`);
  }
  const current = record("Continuing household", pairedUnit, dates.originalStart, dates.currentEnd);
  const upcoming = record("Separate future household", pairedUnit, dates.successorStart, dates.successorEnd);
  const waiting = record("Keys already delivered", pendingPromotionUnit, dates.late, dates.successorEnd);
  const noShow = record("Scheduled no-show", noShowUnit, dates.late, dates.late);
  const release = record("Released household", releasedUnit, dates.late, dates.successorEnd);
  const returned = record("Early returned household", returnedUnit, dates.originalStart, dates.currentEnd);
  const expired = record("Ended term without handback", expiredUnit, dates.originalStart, dates.early);
  const foreign = record("Private foreign household", foreignUnit, dates.originalStart, dates.currentEnd, quote(separateProperty));
  function expiredReservation(label, unitId) {
    const reservation = record(label, unitId, dates.late, dates.late);
    assert.equal(reservation.possessionStatus, "scheduled");
    // Age only this synthetic scheduled episode so the property read can use its real local clock.
    const day = quote(dates.early);
    sql(`begin;
      update public.leases set start_date=${day},end_date=${day} where organization_id=${org} and id=${quote(reservation.leaseId)};
      update public.charge_schedules set starts_on=${day},ends_on=${day},next_run_on=${day},due_day=extract(day from ${day}::date)
        where organization_id=${org} and id=${quote(reservation.chargeScheduleId)};
      update public.tenancies set possession_start=${day},possession_end=${day}
        where organization_id=${org} and id=${quote(reservation.tenancyId)} and status='scheduled';
      commit;`);
    return reservation;
  }
  const expiredWithSuccessor = expiredReservation("Ended scheduled reservation with successor", expiredWithSuccessorUnit);
  const expiredAlone = expiredReservation("Ended scheduled reservation", expiredAloneUnit);
  const followingReservation = record("Future reservation after ended window", expiredWithSuccessorUnit, dates.successorStart, dates.successorEnd);
  assert.equal(followingReservation.possessionStatus, "scheduled");
  assert.equal(current.possessionStatus, "active");
  assert.equal(upcoming.possessionStatus, "scheduled");
  assert.equal(waiting.possessionStatus, "scheduled");

  function moveIn({ tenancyId }, version, action, on) {
    const detail = action === "handover" ? "2,'Private fixture condition note',true" : "null,null,false";
    return command(admin, `record_tenancy_move_in(${org},${quote(tenancyId)},${version},${key()},${quote(action)},${quote(on)},${detail})`);
  }
  for (const currentEpisode of [current, returned, expired, foreign]) assert.equal(moveIn(currentEpisode, 0, "handover", dates.early).state, "handed_over");
  for (const scheduled of [noShow, release]) assert.equal(moveIn(scheduled, 0, "plan", dates.late).state, "planned");
  assert.equal(command(admin, `transition_tenancy_closeout(${org},${quote(returned.tenancyId)},'record_return',0,
    ${quote(dates.early)},true,${key()})`).state, "returned");
  sql(`update public.properties set time_zone=${quote(lateZone)} where organization_id=${org} and id=${property};`);
  assert.equal(moveIn(waiting, 0, "handover", dates.late).state, "handed_over");
  assert.equal(moveIn(noShow, 1, "no_show", dates.late).state, "no_show");
  assert.equal(moveIn(release, 1, "no_show", dates.late).state, "no_show");
  assert.equal(command(admin, `release_unstarted_tenancy_reservation(${org},${quote(release.tenancyId)},2,${key()},
    'Private synthetic release reference',true)`).tenancyId, release.tenancyId);

  const historical = 1040;
  // Exercise old closed leases with no handback record and tied history timestamps beyond the REST row cap.
  sql(`insert into public.units(organization_id,property_id,unit_code,operational_status)
    select ${org},${property},'ZZ Fixture '||lpad(n::text,4,'0'),
      (case when n<=1024 then 'active' else 'retired' end)::public.unit_operational_status
    from generate_series(1,${historical}) n;
    with archived as materialized (
      select n,gen_random_uuid() as home_id,gen_random_uuid() as lease_id,gen_random_uuid() as receivable_id
      from generate_series(1,${historical}) n
    ), households as (
      insert into public.households(id,organization_id,display_name)
      select home_id,${org},'Legacy household '||n from archived returning id
    ), leases as (
      insert into public.leases(id,organization_id,property_id,unit_id,household_id,country_profile_id,
        start_date,end_date,rent_amount_minor,currency_code,status)
      select a.lease_id,${org},${property},${quote(returnedUnit)},h.id,p.country_profile_id,'2020-01-01','2021-01-01',100000,'USD','expired'
      from archived a join households h on h.id=a.home_id cross join public.properties p where p.id=${property}
      returning id,household_id
    ), accounts as (
      insert into public.receivable_accounts(id,organization_id,accounting_book_id,public_reference,currency_code)
      select receivable_id,${org},${book},'historic-'||n,'USD' from archived returning id
    ) insert into public.tenancies(organization_id,property_id,unit_id,household_id,lease_id,receivable_account_id,
      possession_start,possession_end,status,updated_at)
    select ${org},${property},${quote(returnedUnit)},l.household_id,l.id,accounts.id,'2020-01-01','2021-01-01','closed','2021-01-02T00:00:00Z'
    from archived a join leases l on l.id=a.lease_id join accounts on accounts.id=a.receivable_id;`);

  const workspace = (who, { target = primaryProperty, unitAfter = null, view = "current", after = null, pageSize = 50, organization = org } = {}) =>
    command(who, `get_operator_property_workspace(${organization},${quote(target)},${unitAfter ? quote(unitAfter) : "null"},
      ${quote(view)},${after ? quote(after) : "null"},${pageSize})`, "aal1");
  const first = workspace(admin);
  const counts = { current: 3, scheduled: 6, history: historical + 2 };
  const possessions = { confirmed: 3, unconfirmed: 1, conflicts: 0 };
  assert.equal(first.property.id, primaryProperty);
  const controlPermissions = ({ property: item }) => ({ canManageProperty: item.canManageProperty, canManageLeases: item.canManageLeases });
  const propertyManagerControls = { canManageProperty: true, canManageLeases: true };
  assert.deepEqual(controlPermissions(first), propertyManagerControls);
  assert.deepEqual(controlPermissions(workspace(predecessor)), propertyManagerControls);
  assert.equal(first.property.unitCount, 1033);
  assert.equal(first.units.total, historical + 9);
  assert.equal(first.units.items.length, 50);
  assert.deepEqual(first.tenancies.counts, counts);
  assert.equal(first.tenancies.localToday, dates.late);
  assert.deepEqual(first.tenancies.possessionCounts, possessions);
  const unitState = (id) => first.units.items.find((item) => item.id === id).possession;
  assert.deepEqual(unitState(pairedUnit), { state: "confirmed", householdName: "Continuing household",
    handedOverOn: dates.early, scheduledStart: dates.successorStart });
  assert.deepEqual(unitState(pendingPromotionUnit), { state: "confirmed", householdName: "Keys already delivered",
    handedOverOn: dates.late, scheduledStart: null });
  assert.deepEqual(unitState(noShowUnit), { state: "none", householdName: null, handedOverOn: null, scheduledStart: dates.late });
  assert.deepEqual(unitState(returnedUnit), { state: "none", householdName: null, handedOverOn: null, scheduledStart: null });
  assert.equal(unitState(expiredUnit).state, "confirmed");
  assert.deepEqual(unitState(expiredWithSuccessorUnit), { state: "none", householdName: null, handedOverOn: null, scheduledStart: dates.successorStart });
  assert.deepEqual(unitState(expiredAloneUnit), { state: "none", householdName: null, handedOverOn: null, scheduledStart: null });
  const prior = first.tenancies.items.find(({ id }) => id === older.tenancyId);
  assert.equal(prior.handoverState, "unplanned");
  assert.equal(prior.handedOverOn, null);
  assert.equal(first.tenancies.items.find(({ id }) => id === expired.tenancyId).termPosition, "ended");
  assert.ok(!JSON.stringify(first).includes("Private fixture condition note"));
  assert.ok(!JSON.stringify(first).includes("keys_transferred"));

  const scheduled = workspace(admin, { view: "scheduled" }).tenancies.items;
  assert.deepEqual(scheduled.map(({ id }) => id).sort(), [upcoming, waiting, noShow, expiredWithSuccessor, expiredAlone, followingReservation]
    .map(({ tenancyId }) => tenancyId).sort());
  assert.equal(scheduled.find(({ id }) => id === upcoming.tenancyId).termPosition, "upcoming");
  assert.equal(scheduled.find(({ id }) => id === waiting.tenancyId).handoverState, "handed_over");
  assert.equal(scheduled.find(({ id }) => id === waiting.tenancyId).termPosition, "current");
  assert.equal(scheduled.find(({ id }) => id === noShow.tenancyId).handoverState, "no_show");
  assert.equal(scheduled.find(({ id }) => id === noShow.tenancyId).possessionEnd, dates.late);
  for (const reservation of [expiredWithSuccessor, expiredAlone]) {
    const row = scheduled.find(({ id }) => id === reservation.tenancyId);
    assert.equal(row.status, "scheduled");
    assert.equal(row.possessionStart, dates.early);
    assert.equal(row.possessionEnd, dates.early);
    assert.equal(row.handoverState, "unplanned");
  }

  const expectedUnits = JSON.parse(sql(`select jsonb_agg(id order by unit_code,id) from public.units where property_id=${property};`));
  const expectedHistory = JSON.parse(sql(`select jsonb_agg(id order by updated_at desc,id) from public.tenancies
    where property_id=${property} and status='closed';`));
  const seenUnits = [];
  const seenTenancies = [];
  let options = { view: "history" };
  for (let pageNumber = 0; ; pageNumber += 1) {
    const page = workspace(admin, options);
    assert.ok(pageNumber < 22);
    assert.deepEqual(page.tenancies.counts, counts);
    assert.deepEqual(page.tenancies.possessionCounts, possessions);
    seenUnits.push(...page.units.items.map(({ id }) => id));
    seenTenancies.push(...page.tenancies.items.map(({ id }) => id));
    if (pageNumber === 0) {
      const history = page.tenancies.items;
      assert.equal(history.find(({ id }) => id === returned.tenancyId).returnedOn, dates.early);
      assert.equal(history.find(({ id }) => id === returned.tenancyId).termEnd, dates.currentEnd);
      assert.equal(history.find(({ id }) => id === release.tenancyId).reservationReleased, true);
      assert.equal(history.find(({ id }) => id === release.tenancyId).returnedOn, null);
      assert.ok(!JSON.stringify(history).includes("Private synthetic release reference"));
      assert.ok(history.some(({ householdName, returnedOn }) => householdName.startsWith("Legacy household ") && returnedOn === null));
    }
    if (!page.units.nextId && !page.tenancies.nextId) break;
    assert.ok(page.units.nextId && page.tenancies.nextId, "Fixture pages must end together.");
    options = { ...options, unitAfter: page.units.nextId, after: page.tenancies.nextId };
  }
  assert.deepEqual(seenUnits, expectedUnits);
  assert.deepEqual(seenTenancies, expectedHistory);

  assert.equal(workspace(admin, { unitAfter: foreignUnit }).units.invalidCursor, true);
  assert.equal(workspace(admin, { view: "history", after: upcoming.tenancyId }).tenancies.invalidCursor, true);
  assert.equal(workspace(admin, { view: "current", after: returned.tenancyId }).tenancies.invalidCursor, true);
  assert.equal(workspace(predecessor, { target: separateProperty }), null);
  assert.equal(workspace(successor), null);
  const inventoryOnly = workspace(successor, { target: separateProperty });
  assert.equal(inventoryOnly.property.id, separateProperty);
  assert.deepEqual(controlPermissions(inventoryOnly), { canManageProperty: false, canManageLeases: false });
  assert.equal(inventoryOnly.units.items[0].possession, null);
  assert.equal(inventoryOnly.tenancies, null);
  const admittedForeign = workspace(admin, { target: separateProperty });
  assert.equal(admittedForeign.property.bookName, inventoryOnly.property.bookName);
  assert.equal(admittedForeign.tenancies.counts.current, 1);
  assert.equal(admittedForeign.tenancies.items[0].householdName, "Private foreign household");
  assert.equal(admittedForeign.tenancies.items[0].handedOverOn, dates.early);
  assert.equal(admittedForeign.tenancies.possessionCounts.confirmed, 1);
  assert.ok(!JSON.stringify(inventoryOnly).includes("Private foreign household"));
  const leaseOperator = { id: randomUUID() };
  sql(`insert into auth.users(id,email,email_confirmed_at)
    values(${quote(leaseOperator.id)},${quote(`lease-operator-${leaseOperator.id}@example.invalid`)},now());
    with member as (
      insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values(${org},${quote(leaseOperator.id)},'leasing_agent','active') returning id
    ) insert into public.membership_property_scopes(organization_id,membership_id,property_id)
    select ${org},id,${quote(separateProperty)} from member;`);
  assert.deepEqual(controlPermissions(workspace(leaseOperator, { target: separateProperty })),
    { canManageProperty: false, canManageLeases: true });
  assert.equal(workspace(leaseOperator), null);
  assert.throws(() => command(successor, `create_unit(${org},${quote(separateProperty)},null,'Not permitted','Apartment',1,1,750,${key()})`, "aal1"),
    /PROPERTY_SCOPE_DENIED/);
  assert.throws(() => command(successor, `activate_existing_lease(${org},${quote(separateProperty)},${quote(foreignUnit)},
    '{}'::jsonb,'{}'::jsonb,0,null,${key()})`, "aal1"), /PROPERTY_SCOPE_DENIED/);
  const communitySave = (who) => command(who, `save_living_community_profile(${quote(separateProperty)},
    ${quote(`fixture-portal-${foreignUnit.slice(0, 8)}`)},'Fixture community','', 'Fixture welcome',null,null,
    array[]::text[],array[]::text[],null,null,'draft',0,${key()})`, "aal1");
  assert.equal(communitySave(admin).status, "draft");
  assert.equal(actor(successor, `select display_name from public.living_community_profiles where property_id=${quote(separateProperty)};`, "aal1"),
    "Fixture community");
  assert.throws(() => communitySave(successor), /PROPERTY_SCOPE_DENIED/);
  assert.throws(() => command(successor, `get_tenancy_move_in(${org},${quote(foreign.tenancyId)})`, "aal1"), /MOVE_IN_TENANCY_NOT_FOUND/);
  assert.throws(() => workspace(ownerA), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => workspace(resident), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => workspace(admin, { pageSize: 51 }), /INVALID_PROPERTY_WORKSPACE_REQUEST/);
  assert.throws(() => workspace(admin, { organization: quote(randomUUID()) }), /ORGANIZATION_SCOPE_DENIED/);
  assert.throws(() => actor(admin, `set crecy.active_organization_id=${org};
    select public.get_operator_property_workspace(${quote(randomUUID())},${property},null,'current',null,25);`), /ORGANIZATION_SCOPE_DENIED/);
  for (const role of ["anon", "service_role"]) {
    assert.throws(() => sql(`set role ${role}; select public.get_operator_property_workspace(${org},${property},null,'current',null,25);`), /permission denied/);
  }

  console.log(JSON.stringify({ postgres, migrations, units: seenUnits.length, historicalTenancies: seenTenancies.length,
    counts, possessions, exactScopedCursors: true, legacyWithoutHandover: true, scheduledWithHandover: true,
    survivingPossessionAfterTerm: true, handbackAndReleaseSeparate: true, endedScheduledWindowsRetained: 2, inclusiveSchedulingEndRetained: true,
    scopedControlPermissions: true, separateLeasePermission: true, inventoryReaderWriteCommandsDenied: true }));
});
