import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

export async function validateTenancyMoveIn(db, { assert, expectDatabaseError, migrationsApplied = false,
  assertResidentChecklist = false, assertListingAvailability = false, assertConditionInspection = false }) {
  await db.exec("reset role");
  if (!migrationsApplied) await db.exec(await readFile(new URL("../supabase/migrations/20261122152304_record_tenancy_move_in_handover.sql", import.meta.url), "utf8"));

  const [owner, outsider, documentId, versionId] = Array.from({ length: 4 }, () => randomUUID());
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'move-in-owner@example.com',now()),($2,'move-in-outsider@example.com',now())", [owner, outsider]);
  const rpc = async (sql, args = []) => (await db.query("select public." + sql + " as result", args)).rows[0].result;
  const act = async (actor = owner) => {
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal','aal2',false),set_config('request.jwt.claims','',false)", [actor]);
  };
  const service = () => db.exec("reset role; set role service_role");
  await service();
  const { organizationId } = await rpc("create_organization_as_actor($1,'Move-in fixture','move-in-fixture','self_managing','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',$2)", [owner, randomUUID()]);
  await act();
  const rental = await rpc("create_homeowner_rental($1,$2::jsonb,$3)", [organizationId, JSON.stringify({
    property: { kind: "new", accountingBookId: null, legalName: "Fixture Owner", entityType: "individual",
      name: "Move-in House", addressLine1: "17 Fixture Road", addressLine2: "", locality: "Richmond",
      subdivisionCode: "VA", postalCode: "23220", countryCode: "US", timeZone: "America/New_York" },
    space: { name: "Suite", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private",
      kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
  }), randomUUID()]);

  await db.exec("reset role");
  const { today, tomorrow, end } = (await db.query("select d::text as today,(d+1)::text as tomorrow,(d+5)::text as end from (select (now() at time zone 'America/New_York')::date as d) x")).rows[0];
  await db.query("insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,source,status,operator_supplied_unverified,created_by) values($1,$2,$3,$4,'signed_lease','Move-in fixture lease','operator_supplied','active',true,$5)", [documentId, organizationId, rental.propertyId, rental.unitId, owner]);
  await db.query("insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status) values($1,$2,$3,1,'private-documents',$4,'application/pdf',100,$5,'fixture.pdf',$6,'clean')", [versionId,organizationId,documentId,"organizations/" + organizationId + "/unit/" + rental.unitId + "/" + versionId + "/fixture.pdf","c".repeat(64),owner]);

  let published;
  let listingDetails;
  const publish = (listingId, version) => rpc("set_rental_listing_status($1,$2,$3,'published',$4)", [organizationId,listingId,version,randomUUID()]);
  const saveListing = (details, version) => rpc("save_rental_listing($1,$2,$3,$4::jsonb,$5)", [organizationId,rental.unitId,version,JSON.stringify(details),randomUUID()]);
  if (assertListingAvailability) {
    // Seed clean photo metadata for the listing availability test.
    const [photo, photoVersion] = [randomUUID(),randomUUID()];
    await db.query("insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,source,status,operator_supplied_unverified,created_by) values($1,$2,$3,$4,'rental_listing_photo','Fixture listing photo','operator_supplied','active',true,$5)", [photo,organizationId,rental.propertyId,rental.unitId,owner]);
    await db.query("insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status) values($1,$2,$3,1,'private-documents',$4,'image/jpeg',100,$5,'fixture.jpg',$6,'clean')", [photoVersion,organizationId,photo,`organizations/${organizationId}/unit/${rental.unitId}/${photoVersion}/fixture.jpg`,"d".repeat(64),owner]);
    listingDetails = { title:"Direct occupancy fixture", summary:"Synthetic private rental listing for testing", rentAmountMinor:10000,
      availableOn:today, visibility:"unlisted", photos:[{ documentVersionId:photoVersion, altText:"Fixture photograph" }] };
    await act();
    const draft = await saveListing(listingDetails, 0);
    published = await publish(draft.listingId, draft.version);
    await service();
    assert((await rpc("get_public_rental_listing($1)", [published.publicId]))?.publicId === published.publicId,
      "Vacant listing was not readable before activation.");
  }

  await act();
  const tenure = await rpc("activate_existing_lease($1,$2,$3,$4::jsonb,$5::jsonb,0,$6,$7)", [
    organizationId,rental.propertyId,rental.unitId,JSON.stringify({ displayName:"Move-in household", members:[
      { firstName:"Fixture",lastName:"Resident",email:"move-in-resident@example.com",primaryContact:true,financiallyResponsible:true },
    ] }),JSON.stringify({ source:"operator_supplied",startDate:today,endDate:end,rentAmountMinor:10000,
      currencyCode:"USD",rentFrequency:"monthly",signedDocumentId:documentId }),today,randomUUID(),
  ]);
  if (assertListingAvailability) {
    await service();
    assert((await rpc("get_public_rental_listing($1)", [published.publicId])) === null,
      "Direct signed-lease activation left the occupied listing public.");
    await db.exec("reset role");
    const paused = (await db.query("select status,version from public.rental_listings where id=$1", [published.listingId])).rows[0];
    assert(paused.status === "paused" && paused.version === published.version+1, "Occupancy did not durably pause the listing once.");
    await act();
    await expectDatabaseError(() => publish(published.listingId, paused.version), "LISTING_AVAILABILITY_CONFLICT");
    const future = (await db.query("select ($1::date+1)::text as day", [end])).rows[0].day;
    const edited = await saveListing({ ...listingDetails, availableOn:future }, paused.version);
    await publish(edited.listingId, edited.version);
    await service();
    assert((await rpc("get_public_rental_listing($1)", [published.publicId]))?.availableOn === future,
      "A nonoverlapping future availability date could not be advertised.");
  }
  // Model a preexisting due reservation before the clock worker picks it up.
  await db.exec("reset role");
  await db.query("update public.tenancies set status='scheduled' where id=$1", [tenure.tenancyId]);
  await db.query("update public.leases set signed_document_version_id=$2 where id=$1", [tenure.leaseId, versionId]);
  const resident = randomUUID();
  if (assertResidentChecklist) {
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'move-in-resident@example.com',now())", [resident]);
    await db.query(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
      select $2,t.organization_id,'resident_person',m.person_id,'active' from public.tenancies t
      join public.household_members m on m.organization_id=t.organization_id and m.household_id=t.household_id
      where t.id=$1 and m.is_financially_responsible`, [tenure.tenancyId,resident]);
  }

  const status = () => rpc("get_tenancy_move_in($1,$2)",[organizationId,tenure.tenancyId]);
  const checkResident = async (expectedState, appointmentOn = null, handedOverOn = null) => {
    if (!assertResidentChecklist) return;
    await act(outsider);
    assert((await rpc("get_resident_move_in_checklist(null)")).items.length===0, "An outsider obtained a move-in date.");
    await act(resident);
    const checklist = (await rpc("get_resident_move_in_checklist(null)")).items;
    const item = checklist[0];
    assert(checklist.length===1 && item.tenancyId===tenure.tenancyId && item.startOn===today
      && item.state===expectedState && item.appointmentOn===appointmentOn && item.handedOverOn===handedOverOn
      && Object.keys(item).sort().join(",")==="appointmentOn,handedOverOn,propertyName,startOn,state,tenancyId,unitCode",
      "Resident move-in projection did not follow the exact handover or included private operator fields.");
    await act();
  };
  const change = (version, action, date, { operation = randomUUID(), keys = null, condition = null, keepDates = false } = {}) =>
    rpc("record_tenancy_move_in($1,$2,$3,$4,$5,$6,$7,$8,$9)",[organizationId,tenure.tenancyId,version,operation,action,date,keys,condition,keepDates]);
  const runClock = async () => {
    await service();
    await rpc("start_due_homeowner_tenancies(clock_timestamp(),100)");
    await act();
    return (await status()).status;
  };

  await act(outsider);
  await expectDatabaseError(() => status(), "ORGANIZATION_SCOPE_DENIED");
  await expectDatabaseError(() => change(0,"plan",today), "ORGANIZATION_SCOPE_DENIED");
  await act();
  assert((await status()).state === "unplanned", "New handover status was not empty.");
  await checkResident("unplanned");
  const operation = randomUUID();
  const first = await change(0,"plan",tomorrow,{operation});
  assert(first.state === "planned" && (await change(0,"plan",tomorrow,{operation})).version === 1, "Move-in plan did not replay the exact response.");
  await checkResident("planned", tomorrow);
  await expectDatabaseError(() => change(0,"plan",today,{operation}),"IDEMPOTENCY_CONFLICT");
  await expectDatabaseError(() => change(0,"plan",today),"MOVE_IN_VERSION_CONFLICT");
  assert(await runClock() === "scheduled", "The scheduler released a planned tenancy before handover.");
  assert((await change(1,"plan",today)).version === 2, "The appointment could not be rescheduled.");
  await checkResident("planned", today);
  assert((await change(2,"no_show",today)).state === "no_show", "The at-date no-show was not recorded.");
  await checkResident("no_show", today);
  assert(await runClock() === "scheduled", "The scheduler released a no-show.");
  await expectDatabaseError(() => change(3,"handover",today,{ keys:2,condition:"Fixture condition #1" }),"MOVE_IN_INVALID_INPUT");
  assert((await change(3,"handover",today,{ keys:2,condition:"Fixture condition #1",keepDates:true })).state === "handed_over",
    "The handover was not confirmed with keys and condition.");

  await db.exec("reset role");
  await db.query("update public.document_versions set upload_status='quarantined' where id=$1",[versionId]);
  assert(await runClock() === "scheduled", "A pinned but unclean version released the tenancy.");
  await db.exec("reset role");
  await db.query("update public.document_versions set upload_status='clean' where id=$1",[versionId]);
  assert(await runClock() === "active", "The confirmed and signed tenancy did not start.");
  const final = await status();
  assert(final.version === 4 && final.events.length === 4 && final.keysTransferred === 2 && final.conditionReference === "Fixture condition #1",
    "The move-in record lost confirmed evidence or appointment history.");
  await checkResident("handed_over", null, today);
  await expectDatabaseError(() => change(4,"plan",today),"MOVE_IN_ACTION_UNAVAILABLE");
  await db.exec("reset role");
  const retained = (await db.query("select l.start_date::text as starts,l.end_date::text as ends,s.starts_on::text as first_due from public.leases l join public.charge_schedules s on s.tenancy_id=$2 where l.id=$1", [tenure.leaseId, tenure.tenancyId])).rows[0];
  assert(retained.starts === today && retained.ends === end && retained.first_due === today, "Move-in changed the signed term or previously confirmed rent dates.");
  if (assertConditionInspection) {
    const inspection = randomUUID();
    const items = JSON.stringify([{ label:"  Entry door  ", condition:"worn", notes:"Small scuff" }]);
    const write = (version, operation, finalize = false, when = today) => rpc("save_tenancy_condition_inspection($1,$2,$3,$4,$5,'move_in',$6,$7::jsonb,'Recorded at handover',$8)",
      [organizationId,tenure.tenancyId,inspection,version,operation,when,items,finalize]);
    const detail = () => rpc("get_tenancy_condition_inspection($1,$2,$3)", [organizationId,tenure.tenancyId,inspection]);
    const list = () => rpc("list_tenancy_condition_inspections($1,$2)", [organizationId,tenure.tenancyId]);
    await act(outsider);
    await expectDatabaseError(() => list(), "ORGANIZATION_SCOPE_DENIED");
    await expectDatabaseError(() => write(0, randomUUID()), "ORGANIZATION_SCOPE_DENIED");
    await act();
    await expectDatabaseError(() => write(0, randomUUID(), false, tomorrow), "INSPECTION_INPUT_INVALID");
    await expectDatabaseError(() => write(0, randomUUID(), true), "INSPECTION_DRAFT_REQUIRED");
    const draftOp = randomUUID();
    const draft = await write(0, draftOp);
    assert(draft.id === inspection && draft.version === 1 && draft.finalizedAt === null && (await write(0, draftOp)).version === 1,
      "Inspection draft did not save and replay exactly.");
    await expectDatabaseError(() => write(0, randomUUID()), "INSPECTION_VERSION_CONFLICT");
    const finalOp = randomUUID();
    const finalReceipt = await write(1, finalOp, true);
    assert(finalReceipt.version === 2 && finalReceipt.finalizedAt && (await write(1, finalOp, true)).finalizedAt === finalReceipt.finalizedAt,
      "Inspection finalization did not retain a stable receipt.");
    await expectDatabaseError(() => write(2, randomUUID()), "INSPECTION_FINALIZED");
    await expectDatabaseError(() => rpc("get_tenancy_condition_inspection($1,$2,$3)", [organizationId,randomUUID(),inspection]), "INSPECTION_NOT_FOUND");
    const saved = await detail();
    const history = await list();
    assert(saved.checklist[0].label === "Entry door" && saved.checklist[0].notes === "Small scuff"
      && saved.finalizedAt === finalReceipt.finalizedAt && history.canManage && history.items.length === 1
      && history.items[0].id === inspection, "Inspection read models did not retain the exact finalized checklist and tenancy scope.");
    await db.exec("reset role");
    await expectDatabaseError(() => db.query("update private.tenancy_condition_inspections set notes='Changed' where id=$1", [inspection]), "INSPECTION_FINALIZED");
    const events = (await db.query("select count(*)::int as n from private.outbox_events where aggregate_id=$1 and event_type='tenancy.condition_inspection_finalized'", [inspection])).rows[0].n;
    assert(events === 1, "Finalization emitted multiple events.");
  }
  return { planHold:true, noShowHold:true, rescheduled:true, idempotent:true, scoped:true, exactCleanSource:true, keysAndCondition:true, preservedFinancialDates:true,
    ...(assertResidentChecklist && { residentChecklist: true }), ...(assertListingAvailability && { listingAvailability: true }),
    ...(assertConditionInspection && { conditionInspection: true }) };
}
