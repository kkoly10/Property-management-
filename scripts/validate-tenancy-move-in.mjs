import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

export async function validateTenancyMoveIn(db, { assert, expectDatabaseError, migrationsApplied = false,
  assertResidentChecklist = false, assertListingAvailability = false, assertConditionInspection = false,
  assertInspectionDelivery = false, assertInspectionEvidence = false, assertInspectionRepair = false,
  assertInspectionComparison = false, assertDepositNotices = false, assertDirectSignedVersion = false,
  assertHistoryPage = false }) {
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
      currencyCode:"USD",rentFrequency:"monthly",signedDocumentId:documentId,
      ...(assertDirectSignedVersion && { signedDocumentVersionId:versionId }) }),today,randomUUID(),
  ]);
  if (assertDirectSignedVersion) assert(tenure.signedDocumentVersionId === versionId, "Direct activation did not return the reviewed signed version.");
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
  let noShowVersion = 3;
  if (assertHistoryPage) {
    for (let repeat = 0; repeat < 14; repeat++) {
      await change(noShowVersion, "plan", today);
      await change(noShowVersion + 1, "no_show", today);
      noShowVersion += 2;
    }
  }
  await expectDatabaseError(() => change(noShowVersion,"handover",today,{ keys:2,condition:"Fixture condition #1" }),"MOVE_IN_INVALID_INPUT");
  assert((await change(noShowVersion,"handover",today,{ keys:2,condition:"Fixture condition #1",keepDates:true })).state === "handed_over",
    "The handover was not confirmed with keys and condition.");

  await db.exec("reset role");
  await db.query("update public.document_versions set upload_status='quarantined' where id=$1",[versionId]);
  assert(await runClock() === "scheduled", "A pinned but unclean version released the tenancy.");
  await db.exec("reset role");
  await db.query("update public.document_versions set upload_status='clean' where id=$1",[versionId]);
  assert(await runClock() === "active", "The confirmed and signed tenancy did not start.");
  const final = await status();
  assert(final.version === noShowVersion + 1 && final.events.length === Math.min(final.version, 25)
    && final.keysTransferred === 2 && final.conditionReference === "Fixture condition #1",
    "The move-in record lost confirmed evidence or appointment history.");
  await checkResident("handed_over", null, today);
  await expectDatabaseError(() => change(final.version,"plan",today),"MOVE_IN_ACTION_UNAVAILABLE");
  await db.exec("reset role");
  const retained = (await db.query("select l.start_date::text as starts,l.end_date::text as ends,s.starts_on::text as first_due from public.leases l join public.charge_schedules s on s.tenancy_id=$2 where l.id=$1", [tenure.leaseId, tenure.tenancyId])).rows[0];
  assert(retained.starts === today && retained.ends === end && retained.first_due === today, "Move-in changed the signed term or previously confirmed rent dates.");
  if (assertConditionInspection) {
    const inspection = randomUUID();
    const items = JSON.stringify([{ label:"  Entry door  ", condition:"worn", notes:"Small scuff" },
      ...(assertInspectionRepair ? [{ label:"Window latch",condition:"needs_attention",notes:"Private checklist observation" }] : [])]);
    const write = (version, operation, finalize = false, when = today) => rpc("save_tenancy_condition_inspection($1,$2,$3,$4,$5,'move_in',$6,$7::jsonb,'Recorded at handover',$8)",
      [organizationId,tenure.tenancyId,inspection,version,operation,when,items,finalize]);
    const detail = () => rpc("get_tenancy_condition_inspection($1,$2,$3)", [organizationId,tenure.tenancyId,inspection]);
    const list = () => rpc("list_tenancy_condition_inspections($1,$2)", [organizationId,tenure.tenancyId]);
    const repairs = () => rpc("list_condition_inspection_repairs($1,$2,$3)", [organizationId,tenure.tenancyId,inspection]);
    const repair = (index = 1, title = "Repair window latch") => rpc("create_condition_inspection_repair($1,$2,$3,$4,$5,'The latch does not close.')",
      [organizationId,tenure.tenancyId,inspection,index,title]);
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
    if (assertInspectionRepair) await expectDatabaseError(() => repair(), "INSPECTION_NOT_FOUND");
    await expectDatabaseError(() => write(0, randomUUID()), "INSPECTION_VERSION_CONFLICT");
    const evidenceVersion = randomUUID();
    const evidenceDocument = randomUUID();
    const attachment = () => rpc("attach_condition_inspection_evidence($1,$2,$3,$4)",
      [organizationId,tenure.tenancyId,inspection,evidenceVersion]);
    if (assertInspectionEvidence) {
      await db.exec("reset role");
      await db.query("insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by) values($1,$2,$3,$4,'deposit_evidence','Condition photo',$5)",
        [evidenceDocument,organizationId,rental.propertyId,rental.unitId,owner]);
      await db.query(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
        mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
        values($1,$2,$3,1,'private-documents',$4,'image/png',25,$5,'condition.png',$6,'quarantined')`,
      [evidenceVersion,organizationId,evidenceDocument,"fixture/"+evidenceVersion,"c".repeat(64),owner]);
      await act();
      await expectDatabaseError(() => attachment(), "INSPECTION_EVIDENCE_UNAVAILABLE");
      await db.exec("reset role");
      await db.query("update public.document_versions set upload_status='clean' where id=$1",[evidenceVersion]);
      await act(outsider);
      await expectDatabaseError(() => attachment(), "ORGANIZATION_SCOPE_DENIED");
      await act();
      await attachment();
      await attachment();
      const attached = await rpc("get_condition_inspection_evidence($1,$2,$3,'Condition')",[organizationId,tenure.tenancyId,inspection]);
      assert(attached.attached.length === 1 && attached.attached[0].versionId === evidenceVersion && attached.attached[0].available,
        "The exact clean evidence version did not remain attached.");
    }
    const finalOp = randomUUID();
    const finalReceipt = await write(1, finalOp, true);
    assert(finalReceipt.version === 2 && finalReceipt.finalizedAt && (await write(1, finalOp, true)).finalizedAt === finalReceipt.finalizedAt,
      "Inspection finalization did not retain a stable receipt.");
    await expectDatabaseError(() => write(2, randomUUID()), "INSPECTION_FINALIZED");
    if (assertInspectionEvidence) {
      await attachment();
      await expectDatabaseError(() => rpc("attach_condition_inspection_evidence($1,$2,$3,$4)",
        [organizationId,tenure.tenancyId,inspection,randomUUID()]), "INSPECTION_FINALIZED");
    }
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
    if (assertInspectionRepair) {
      await act(outsider);
      await expectDatabaseError(() => repair(), "ORGANIZATION_SCOPE_DENIED");
      await act();
      await expectDatabaseError(() => repair(0), "INSPECTION_REPAIR_INVALID");
      const requestId = await repair();
      assert(await repair() === requestId, "The same finalized finding created a duplicate repair.");
      await expectDatabaseError(() => repair(1,"Different request"), "INSPECTION_REPAIR_ALREADY_CREATED");
      assert((await repairs())[0].requestId === requestId, "The repair is missing from the finalized inspection.");
      await db.exec("reset role");
      const request = (await db.query("select property_id,unit_id,tenancy_id,description from public.maintenance_requests where id=$1", [requestId])).rows[0];
      assert(request?.property_id === rental.propertyId && request.unit_id === rental.unitId && request.tenancy_id === null
        && request.description === "The latch does not close.", "The repair copied private notes or the former resident's tenancy.");
    }
    let checkInspectionRevocation;
    let readDepositNotices;
    if (assertInspectionDelivery) {
      await act();
      const [option] = await rpc("get_condition_inspection_delivery_options($1,$2,$3)", [organizationId,tenure.tenancyId,inspection]);
      assert(option && !option.deliveredAt, "Only an eligible named resident should be offered for delivery.");
      const share = () => rpc("deliver_condition_inspection($1,$2,$3,$4)", [organizationId,tenure.tenancyId,inspection,option.relationshipId]);
      const delivery = await share();
      assert(delivery && (await share()) === delivery, "Inspection delivery must replay its original identifier.");
      const get = () => rpc("get_my_condition_inspection($1)", [delivery]);
      const reply = (decision, comment, operationId) => rpc("respond_to_condition_inspection($1,$2,$3,$4)", [delivery,decision,comment,operationId]);
      await act(outsider);
      assert(await get() === null, "An outsider read a delivered inspection.");
      await expectDatabaseError(() => reply("acknowledged",null,randomUUID()), "INSPECTION_NOT_FOUND");
      await act(resident);
      assert((await rpc("list_my_condition_inspections()")).some((row) => row.deliveryId === delivery), "A resident could not find their delivered report.");
      assert((await get()).checklist[0].label === "Entry door", "The delivered record lost its immutable checklist.");
      await expectDatabaseError(() => reply("disagreed","",randomUUID()), "INSPECTION_RESPONSE_INVALID");
      const responseOp = randomUUID();
      await reply("disagreed","The door has more than a scuff.",responseOp);
      await reply("disagreed","The door has more than a scuff.",responseOp);
      await expectDatabaseError(() => reply("acknowledged",null,randomUUID()), "INSPECTION_ALREADY_ANSWERED");
      await act();
      const [response] = await rpc("get_condition_inspection_delivery_options($1,$2,$3)", [organizationId,tenure.tenancyId,inspection]);
      assert(response.decision === "disagreed" && response.comment === "The door has more than a scuff.", "The operator lost the resident's response.");
      checkInspectionRevocation = async () => {
        await db.exec("reset role");
        await db.query("update public.user_relationships set status='revoked' where id=$1", [option.relationshipId]);
        await act(resident);
        assert(await get() === null && (await rpc("list_my_condition_inspections()")).length === 0, "An ended relationship retained resident access.");
        if (readDepositNotices) assert((await readDepositNotices()).length === 0, "A revoked relationship retained deposit disclosure.");
        await act();
        assert((await rpc("get_condition_inspection_delivery_options($1,$2,$3)", [organizationId,tenure.tenancyId,inspection]))[0].decision === "disagreed",
          "The prior response disappeared from the operator record after revocation.");
        await db.exec("reset role");
      };
    }
    if (assertInspectionComparison) {
      await act();
      const moveOut = randomUUID();
      const saveMoveOut = (revision, finalize) => rpc("save_tenancy_condition_inspection($1,$2,$3,$4,$5,'move_out',$6,$7::jsonb,'Observed at return',$8)",
        [organizationId,tenure.tenancyId,moveOut,revision,randomUUID(),today,items,finalize]);
      const compare = (id = moveOut, tenancy = tenure.tenancyId) => rpc("get_previous_finalized_condition_inspection($1,$2,$3)", [organizationId,tenancy,id]);
      await saveMoveOut(0,false);
      assert(await compare() === null, "A draft exposed the comparison.");
      await rpc("attach_condition_inspection_evidence($1,$2,$3,$4)", [organizationId,tenure.tenancyId,moveOut,evidenceVersion]);
      await saveMoveOut(1,true);
      assert((await compare()).id === inspection && await compare(moveOut,randomUUID()) === null,
        "The comparison left the exact tenancy or missed its previous finalized inspection.");
      await act(outsider);
      await expectDatabaseError(() => compare(), "ORGANIZATION_SCOPE_DENIED");
      await act();

      const recordDeposit = (revision, entry) => rpc("record_tenancy_deposit_entry($1,$2,$3,$4,$5::jsonb)",
        [organizationId,tenure.tenancyId,revision,randomUUID(),JSON.stringify(entry)]);
      await recordDeposit(0,{ kind:"obligation",effectiveOn:today,amountMinor:10000 });
      const receipt = await recordDeposit(1,{ kind:"receipt",effectiveOn:today,amountMinor:10000,confirmed:true,
        reference:"MOVE-IN EXT-1",custodian:"External custodian" });
      const disposition = { effectiveOn:today,confirmed:true,targetId:receipt.entryId };
      const deduction = await recordDeposit(2,{ ...disposition,kind:"deduction",amountMinor:2500,
        reference:"MOVE-OUT EXT-2",detail:"Externally approved latch repair",evidenceVersionId:evidenceVersion,
        noticeReference:"NOTICE-1",approvalReference:"APPROVAL-1" });
      const refund = await recordDeposit(3,{ ...disposition,kind:"refund",amountMinor:7500,reference:"MOVE-OUT EXT-3" });
      const correction = await recordDeposit(4,{ kind:"correction",targetId:deduction.entryId,detail:"Original deduction was recorded in error." });
      const register = await rpc("get_tenancy_deposit($1,$2)", [organizationId,tenure.tenancyId]);
      const original = register.entries.find((entry) => entry.id === deduction.entryId);
      assert(register.heldMinor === "2500" && register.entries.length === 5 && original?.corrected && original.evidenceVersionId === evidenceVersion,
        "External deposit correction did not preserve the original inspection evidence and custody balance.");
      if (assertDepositNotices) {
        const [recipient] = await rpc("get_condition_inspection_delivery_options($1,$2,$3)", [organizationId,tenure.tenancyId,moveOut]);
        const moveOutDelivery = await rpc("deliver_condition_inspection($1,$2,$3,$4)", [organizationId,tenure.tenancyId,moveOut,recipient.relationshipId]);
        const noticeOptions = () => rpc("get_inspection_deposit_notice_options($1,$2,$3)", [organizationId,tenure.tenancyId,moveOut]);
        const shareNotice = (entryId, explanation, deliveryId = moveOutDelivery) => rpc("share_inspection_deposit_notice($1,$2,$3,$4,$5,$6)",
          [organizationId,tenure.tenancyId,moveOut,deliveryId,entryId,explanation]);
        readDepositNotices = () => rpc("get_my_inspection_deposit_notices($1)", [moveOutDelivery]);
        const explanation = "The original external register recorded an itemized deduction.";
        assert((await noticeOptions()).recipients[0].deliveryId === moveOutDelivery, "The exact shared resident is missing from deposit notice options.");
        await expectDatabaseError(() => shareNotice(correction.entryId,"The original amount was corrected."), "DEPOSIT_NOTICE_ENTRY_UNAVAILABLE");
        await expectDatabaseError(() => shareNotice(deduction.entryId,explanation,randomUUID()), "DEPOSIT_NOTICE_RECIPIENT_UNAVAILABLE");
        const firstNotice = await shareNotice(deduction.entryId,explanation);
        assert(await shareNotice(deduction.entryId,explanation) === firstNotice, "The deposit notice could not be replayed exactly.");
        await expectDatabaseError(() => shareNotice(deduction.entryId,"A different message about the deduction."), "DEPOSIT_NOTICE_ALREADY_SHARED");
        await shareNotice(correction.entryId,"The prior recorded deduction has been corrected.");
        await shareNotice(refund.entryId,"An external partial refund was recorded.");
        await act(outsider);
        assert((await readDepositNotices()).length === 0, "An outsider read notices by guessing the delivery.");
        await act(resident);
        const notices = await readDepositNotices();
        assert(notices.length === 3 && notices.some((entry) => entry.correctedNoticeId === firstNotice)
          && notices.some((entry) => entry.id === firstNotice && entry.hasCorrection)
          && notices.some((entry) => entry.kind === "refund" && entry.amountMinor === "7500")
          && !/APPROVAL-1|MOVE-OUT EXT|latch repair/.test(JSON.stringify(notices)),
          "The resident did not see the scoped correction and refund or received private register text.");
      }
      await db.exec("reset role");
    }
    await checkInspectionRevocation?.();
  }
  if (assertHistoryPage) {
    await act();
    const history = (before = null, limit = 25, tenancy = tenure.tenancyId) => rpc(
      "get_tenancy_move_in_history_page($1,$2,$3,$4)", [organizationId, tenancy, before, limit],
    );
    const firstPage = await history();
    const older = await history(firstPage.nextBeforeVersion);
    const events = [...firstPage.events, ...older.events];
    assert(firstPage.tenancyId === tenure.tenancyId && older.tenancyId === tenure.tenancyId && firstPage.events.length === 25
      && older.events.length === 7 && older.nextBeforeVersion === null
      && events.every((event, index) => event.version === final.version - index)
      && JSON.stringify(firstPage.events) === JSON.stringify(final.events), "Handover history duplicated or omitted an exact version.");
    assert(events.every((event) => Object.keys(event).sort().join(",") === "action,date,version")
      && events[0].action === "handover" && events.at(-2).date === today
      && events.at(-1).date === tomorrow && events.at(-1).action === "plan",
      "History lost repeated same-date events or returned private operation details.");
    assert((await history(1)).events.length === 0, "The oldest valid cursor repeated an event.");
    await expectDatabaseError(() => history(0), "INVALID_MOVE_IN_HISTORY_CURSOR");
    await expectDatabaseError(() => history(final.version + 1), "INVALID_MOVE_IN_HISTORY_CURSOR");
    await expectDatabaseError(() => history(null, 51), "INVALID_MOVE_IN_HISTORY_LIMIT");
    await expectDatabaseError(() => history(null, 25, randomUUID()), "MOVE_IN_TENANCY_NOT_FOUND");
    await act(outsider);
    await expectDatabaseError(() => history(), "ORGANIZATION_SCOPE_DENIED");
    await act();
    const returned = await rpc("transition_tenancy_closeout($1,$2,'record_return',0,$3,true,$4)",
      [organizationId, tenure.tenancyId, today, randomUUID()]);
    assert(returned.state === "returned" && (await status()).status === "closed"
      && JSON.stringify(await history(firstPage.nextBeforeVersion)) === JSON.stringify(older),
    "Recording actual handback changed the earlier handover history.");

    const separate = await rpc("create_homeowner_rental($1,$2::jsonb,$3)", [organizationId, JSON.stringify({
      property: { kind: "new", accountingBookId: null, legalName: "Separate Fixture Owner", entityType: "individual",
        name: "Off-scope Move-in House", addressLine1: "18 Fixture Road", addressLine2: "", locality: "Richmond",
        subdivisionCode: "VA", postalCode: "23220", countryCode: "US", timeZone: "America/New_York" },
      space: { name: "Separate suite", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private",
        kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
    }), randomUUID()]);
    await db.exec("reset role");
    const [membership] = (await db.query(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values($1,$2,'read_only_auditor','active') returning id`, [organizationId, outsider])).rows;
    const scope = (propertyId) => db.query(`insert into public.membership_property_scopes(organization_id,membership_id,property_id)
      values($1,$2,$3)`, [organizationId, membership.id, propertyId]);
    await scope(separate.propertyId);
    await act(outsider);
    await expectDatabaseError(() => history(firstPage.nextBeforeVersion), "MOVE_IN_TENANCY_NOT_FOUND");
    await db.exec("reset role");
    await scope(rental.propertyId);
    await act(outsider);
    assert(JSON.stringify(await history(firstPage.nextBeforeVersion)) === JSON.stringify(older),
      "An exact property lease reader could not recover the former episode.");
    await db.exec("reset role");
  }
  return { planHold:true, noShowHold:true, rescheduled:true, idempotent:true, scoped:true, exactCleanSource:true, keysAndCondition:true, preservedFinancialDates:true,
    ...(assertHistoryPage && { handoverHistoryVersions: final.version, handoverHistoryAfterReturn: true, handoverHistoryScoped: true }),
    ...(assertDirectSignedVersion && { directSignedVersionPinned: true }),
    ...(assertResidentChecklist && { residentChecklist: true }), ...(assertListingAvailability && { listingAvailability: true }),
    ...(assertConditionInspection && { conditionInspection: true }), ...(assertInspectionDelivery && { inspectionDelivery: true }),
    ...(assertInspectionEvidence && { inspectionEvidence: true }), ...(assertInspectionRepair && { repairFromFinalizedFinding: true }),
    ...(assertInspectionComparison && { inspectionComparisonAndExternalDepositCorrection: true }),
    ...(assertDepositNotices && { exactResidentDepositNotices: true }) };
}
