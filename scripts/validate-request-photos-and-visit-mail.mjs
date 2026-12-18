/**
 * The first owner approval and booked visits reach the inbox, and a resident's repair photos reach the
 * staff and owners who need them -- and nobody else.
 *
 * Drives the real commands (submit, create work order, accept, schedule, reschedule, start) so the
 * events are the ones production writes, then checks the queue. Photos are seeded as the superuser in
 * the states the scanner leaves them in. Everything runs in one rolled-back transaction.
 */
export async function validateRequestPhotosAndVisitMail(db, {
  assert, expectDatabaseError, organizationId, propertyId, otherOrganizationId, tenancyId, vendorId,
  admin, resident, coordinator, ownerA, ownerB, ownerEntityA, otherApprovalId,
}) {
  const as = (user) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${user}'; set request.jwt.claim.aal='aal2'`);
  const result = async (sql, params = []) => (await db.query(sql, params)).rows[0].result;
  const jobs = async (template, recipient) => (await db.exec("reset role"), await db.query(
    `select id,payload,idempotency_key from private.notification_jobs
      where organization_id=$1 and template_code=$2 and recipient_user_id=$3 order by created_at,id`,
    [organizationId, template, recipient])).rows;
  let refusals = 0;
  const refuse = async (label, thunk, message) => {
    await db.exec("savepoint photo_refusal");
    try {
      await expectDatabaseError(thunk, message);
    } catch (error) {
      throw new Error(`${label}: ${error.message}`);
    } finally {
      await db.exec("rollback to savepoint photo_refusal; release savepoint photo_refusal");
    }
    refusals += 1;
  };
  const sameInstant = (a, b) => new Date(a).getTime() === new Date(b).getTime();
  const later = (days, hour) => {
    const at = new Date(Date.now() + days * 86_400_000);
    at.setUTCHours(hour, 0, 0, 0);
    return at.toISOString();
  };

  await db.exec("reset role; begin");
  try {
    const zone = (await db.query("select time_zone from public.properties where id=$1", [propertyId])).rows[0].time_zone;
    const unitId = (await db.query("select unit_id from public.tenancies where id=$1", [tenancyId])).rows[0].unit_id;

    // ---- 1. A work order that needs owner approval from the start emails each owner once -------------
    await as(resident);
    const request = await result(`select public.submit_maintenance_request($1,'plumbing','Water heater is leaking',
      'There is water pooling under the water heater in the utility closet.','high',null,'[]'::jsonb,array[]::uuid[],
      'photo-mail-request-0001') as result`, [tenancyId]);
    const requestId = request.maintenanceRequestId;
    await as(coordinator);
    const createWorkOrder = () => result(`select public.create_and_assign_work_order($1,$2,$3,'Replace the water heater.',
      null,null,180000,'USD',false,null,'photo-mail-order-0001') as result`, [organizationId, requestId, vendorId]);
    const order = await createWorkOrder();
    assert(order.ownerApprovalStatus === "pending", "Fixture: a high estimate did not require owner approval.");
    await db.exec("reset role");
    const approvals = (await db.query(`select id,owner_entity_id from public.owner_approval_requests
      where work_order_id=$1 and status='pending'`, [order.workOrderId])).rows;
    // Earlier steps change who holds the property, so the approvers are read back rather than assumed.
    const approvalA = approvals.find((row) => row.owner_entity_id === ownerEntityA)?.id;
    const others = approvals.filter((row) => row.owner_entity_id !== ownerEntityA);
    assert(approvalA && others.length >= 1,
      `Fixture: unexpected approvers ${JSON.stringify(approvals)}`);
    const askedOf = async (owner, approvalId) => (await jobs("owner_approval_requested", owner))
      .filter((job) => job.payload.approvalId === approvalId);
    const askedA = await askedOf(ownerA, approvalA);
    // Every recipient of every approval on this order gets exactly one email, keyed by the approval.
    const expected = (await db.query(`select a.id as approval_id,r.user_id from public.owner_approval_requests a
      cross join lateral private.owner_entity_recipients(a.organization_id,a.owner_entity_id) r
      where a.work_order_id=$1 and a.status='pending'`, [order.workOrderId])).rows;
    const sent = (await db.query(`select payload->>'approvalId' as approval_id,recipient_user_id as user_id,idempotency_key
      from private.notification_jobs where template_code='owner_approval_requested'
        and payload->>'approvalId' = any($1::text[])`, [approvals.map((row) => row.id)])).rows;
    assert(askedA.length === 1 && expected.length >= 1 && sent.length === expected.length
      && expected.every((row) => sent.filter((job) => job.approval_id === row.approval_id && job.user_id === row.user_id
        && job.idempotency_key === `owner-approval:${row.approval_id}:${row.user_id}`).length === 1),
      "Each owner was not emailed exactly once when a work order needing their approval was created.");
    assert(askedA[0].idempotency_key === `owner-approval:${approvalA}:${ownerA}`
      && askedA[0].payload.amountMinor === 180000 && askedA[0].payload.currencyCode === "USD"
      && askedA[0].payload.approvalType === "work_order_estimate" && askedA[0].payload.propertyName,
      "The first approval email did not carry the approval, the estimate and the property.");
    assert((await Promise.all(others.map((row) => askedOf(ownerA, row.id)))).every((list) => list.length === 0),
      "An owner was emailed about another owner's approval request.");
    await as(coordinator);
    const replayed = await createWorkOrder();
    assert(replayed.workOrderId === order.workOrderId, "Fixture: replaying the work order did not return it.");
    assert((await askedOf(ownerA, approvalA)).length === 1, "Replaying the work order emailed the owner again.");
    // An owner who answers before the email goes out is not asked again by email; the other owners still are.
    await db.exec("reset role; savepoint approval_answered");
    const approvalVersion = (await db.query("select version from public.owner_approval_requests where id=$1", [approvalA])).rows[0].version;
    await as(ownerA);
    await result("select public.respond_to_owner_approval($1,'approved',null,$2,'photo-mail-answer-0001') as result", [approvalA, approvalVersion]);
    await db.exec("reset role");
    const answered = (await db.query(`select payload->>'approvalId' as approval_id,status,last_error from private.notification_jobs
      where template_code='owner_approval_requested' and payload->>'approvalId' = any($1::text[])`, [approvals.map((row) => row.id)])).rows;
    assert(answered.some((job) => job.approval_id === approvalA)
      && answered.filter((job) => job.approval_id === approvalA).every((job) => job.status === "canceled" && job.last_error === "APPROVAL_DECIDED")
      && answered.filter((job) => job.approval_id !== approvalA).every((job) => job.status === "queued"),
      `Answering an approval did not cancel only its own unsent email: ${JSON.stringify(answered)}.`);
    await db.exec("rollback to savepoint approval_answered; release savepoint approval_answered");

    // ---- 2. Booking and moving a visit email the resident the window, once each ----------------------
    const updates = async () => (await jobs("maintenance_request_update", resident))
      .filter((job) => job.payload.requestId === requestId);
    const arranged = await updates();
    assert(arranged.length === 1 && arranged[0].payload.stage === "arranged" && !("scheduledStart" in arranged[0].payload),
      "The resident was not told work was arranged, or was given a visit time that does not exist yet.");

    const firstStart = later(3, 15);
    const firstEnd = later(3, 18);
    await as(coordinator);
    await db.query("select public.transition_work_order($1,1,'accept',null,null,null,null,null,null,'photo-mail-accept-0001')", [order.workOrderId]);
    const schedule = () => result(`select public.transition_work_order($1,2,'schedule',null,$2,$3,null,null,null,
      'photo-mail-schedule-0001') as result`, [order.workOrderId, firstStart, firstEnd]);
    const scheduled = await schedule();
    assert(scheduled.status === "scheduled", "Fixture: the work order was not scheduled.");
    await as(coordinator);
    await schedule();
    const booked = (await updates()).filter((job) => job.payload.stage === "scheduled");
    assert(booked.length === 1 && sameInstant(booked[0].payload.scheduledStart, firstStart)
      && sameInstant(booked[0].payload.scheduledEnd, firstEnd) && booked[0].payload.timeZone === zone
      && booked[0].idempotency_key.startsWith("visit:"),
      "Booking a visit did not email the resident the window in the property's time zone exactly once.");

    const movedStart = later(5, 14);
    const movedEnd = later(5, 16);
    const operation = "c9100000-0000-4000-8000-000000000091";
    await as(coordinator);
    const reschedule = () => result("select public.record_work_order_visit_change($1,$2,3,$3,'reschedule',$4,$5,$6) as result",
      [organizationId, order.workOrderId, operation, "The vendor asked for a later slot.", movedStart, movedEnd]);
    await reschedule();
    await as(coordinator);
    await reschedule();
    const moved = (await updates()).filter((job) => job.payload.stage === "rescheduled");
    assert(moved.length === 1 && sameInstant(moved[0].payload.scheduledStart, movedStart)
      && sameInstant(moved[0].payload.scheduledEnd, movedEnd) && moved[0].payload.timeZone === zone,
      "Moving the visit did not email the resident the new window exactly once.");

    // Starting the work is not a booking: no further mail.
    await as(coordinator);
    await db.query("select public.transition_work_order($1,4,'start',null,null,null,null,null,null,'photo-mail-start-0001')", [order.workOrderId]);
    assert((await updates()).length === 3, "A work order transition other than a booking emailed the resident.");
    const visitTemplates = (await db.query(`select private.notification_template_category('maintenance_request_update') as update,
      private.notification_template_category('owner_approval_requested') as approval`)).rows[0];
    assert(visitTemplates.update === "maintenance" && visitTemplates.approval === "maintenance",
      "Visit or approval mail is not silenceable under the maintenance preference.");

    // ---- 3. The resident's photos --------------------------------------------------------------------
    const addPhoto = async (documentId, versions, attachTo) => {
      await db.exec("reset role");
      await db.query(`insert into public.documents(id,organization_id,property_id,unit_id,tenancy_id,document_type,title,status)
        values ($1,$2,$3,$4,$5,'maintenance_evidence',$6,'active')`,
      [documentId, organizationId, propertyId, unitId, tenancyId, `Resident photo ${documentId.slice(-4)}`]);
      for (const [index, [versionId, status, mime]] of versions.entries()) {
        await db.query(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
            mime_type,size_bytes,sha256_hex,original_filename,upload_status)
          values ($1,$2,$3,$4,'private-documents',$5,$6,4096,$7,$8,$9)`,
        [versionId, organizationId, documentId, index + 1,
          `organizations/${organizationId}/maintenance_request/${attachTo}/${versionId}/photo.jpg`,
          mime ?? "image/jpeg", "b".repeat(64), `IMG_${documentId.slice(-4)} kitchen of Ana.jpg`, status]);
      }
      await db.query("insert into private.maintenance_request_evidence(organization_id,maintenance_request_id,document_id) values ($1,$2,$3)",
        [organizationId, attachTo, documentId]);
    };
    const clean = "c9200000-0000-4000-8000-000000000001";
    const scanning = "c9200000-0000-4000-8000-000000000002";
    const rescanning = "c9200000-0000-4000-8000-000000000003";
    const elsewhere = "c9200000-0000-4000-8000-000000000004";
    const notImage = "c9200000-0000-4000-8000-000000000005";
    await addPhoto(clean, [["c9210000-0000-4000-8000-000000000001", "clean"]], requestId);
    await addPhoto(scanning, [["c9210000-0000-4000-8000-000000000002", "quarantined"]], requestId);
    // A newer version still being checked withholds the photo; the older clean version is not served.
    await addPhoto(rescanning, [["c9210000-0000-4000-8000-000000000003", "clean"], ["c9220000-0000-4000-8000-000000000003", "scanning"]], requestId);
    await addPhoto(notImage, [["c9210000-0000-4000-8000-000000000005", "clean", "application/pdf"]], requestId);
    const otherRequestId = (await db.query(`select id from public.maintenance_requests
      where organization_id=$1 and property_id=$2 and id<>$3 order by created_at limit 1`, [organizationId, propertyId, requestId])).rows[0].id;
    await addPhoto(elsewhere, [["c9210000-0000-4000-8000-000000000004", "clean"]], otherRequestId);
    const cleanPath = `organizations/${organizationId}/maintenance_request/${requestId}/c9210000-0000-4000-8000-000000000001/photo.jpg`;

    // Staff with maintenance access list metadata only, and open only the clean current photo.
    const listAs = async (who, org = organizationId, id = requestId) => (await as(who),
      result("select public.get_maintenance_request_photos($1,$2) as result", [org, id]));
    const openAs = async (who, documentId, org = organizationId, id = requestId) => (await as(who),
      result("select public.get_maintenance_request_photo_file($1,$2,$3) as result", [org, id, documentId]));
    for (const who of [admin, coordinator]) {
      const list = await listAs(who);
      const state = Object.fromEntries(list.map((item) => [item.documentId, item.availability]));
      assert(list.length === 4 && state[clean] === "available" && state[scanning] === "checking"
        && state[rescanning] === "checking" && state[notImage] === "unavailable" && !(elsewhere in state),
        "Staff did not see exactly this request's photos with their scan state.");
      assert(list.every((item) => JSON.stringify(Object.keys(item).sort())
        === JSON.stringify(["availability", "documentId", "mimeType", "sizeBytes", "uploadedAt"])),
        "The staff photo list returned fields beyond photo metadata.");
      assert(!JSON.stringify(list).includes("photo.jpg") && !JSON.stringify(list).includes("kitchen"),
        "The staff photo list leaked a storage path or the resident's file name.");
      const file = await openAs(who, clean);
      assert(file.documentId === clean && file.storagePath === cleanPath && file.mimeType === "image/jpeg"
        && file.fileName === `photo-${clean.slice(0, 8)}.jpg` && file.storageBucket === "private-documents",
        "Staff could not open the clean photo, or got the resident's file name with it.");
    }
    const notFound = "MAINTENANCE_PHOTO_NOT_FOUND";
    for (const [label, documentId] of [["a photo still being scanned", scanning], ["a photo whose newer version is being scanned", rescanning],
      ["a file that is not an image", notImage], ["another request's photo", elsewhere],
      ["a document id that is not a photo", "c9200000-0000-4000-8000-0000000000ff"]]) {
      await refuse(`Staff opened ${label}`, () => openAs(admin, documentId), notFound);
    }
    await refuse("Staff opened a photo through another organization", () => openAs(admin, clean, otherOrganizationId), notFound);
    assert((await listAs(admin, otherOrganizationId)).length === 0, "Another organization's context listed this request's photos.");
    await refuse("A resident used the staff photo list", () => listAs(resident), "ORGANIZATION_SCOPE_DENIED");
    await refuse("A resident used the staff photo release", () => openAs(resident, clean), "ORGANIZATION_SCOPE_DENIED");
    await refuse("An owner used the staff photo release", () => openAs(ownerA, clean), "ORGANIZATION_SCOPE_DENIED");

    // Staff in the organization without maintenance access to the property see nothing.
    const accountant = "c9300000-0000-4000-8000-000000000093";
    await db.exec("reset role");
    await db.query("insert into auth.users(id,email,email_confirmed_at) values ($1,'photo-accountant@example.test',now())", [accountant]);
    await db.query(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values ($1,$2,'accountant','active')`, [organizationId, accountant]);
    assert((await listAs(accountant)).length === 0, "Staff without maintenance access listed a resident's photos.");
    await refuse("Staff without maintenance access opened a resident's photo", () => openAs(accountant, clean), notFound);

    // ---- 4. Owners see the photos only on an approval addressed to them ------------------------------
    const detailAs = async (who, approvalId) => (await as(who),
      result("select public.get_owner_approval_detail($1) as result", [approvalId]));
    const ownerOpen = async (who, approvalId, documentId) => (await as(who),
      result("select public.get_owner_approval_evidence_file($1,$2) as result", [approvalId, documentId]));
    const ownerView = await detailAs(ownerA, approvalA);
    const residentFiles = ownerView.evidence.filter((file) => file.source === "resident");
    assert(residentFiles.length === 4 && residentFiles.every((file) => file.title === null)
      && residentFiles.find((file) => file.documentId === clean)?.availability === "available"
      && !residentFiles.some((file) => file.documentId === elsewhere),
      "The owner did not see the resident's photos for this repair, or saw a title the resident's upload carried.");
    assert(ownerView.items[0].evidenceCount === ownerView.evidence.length && ownerView.items[0].propertyTimeZone === zone,
      "The approval's evidence count or time zone disagrees with what the owner is shown.");
    assert(!JSON.stringify(ownerView).includes("kitchen") && !JSON.stringify(ownerView).includes("photo.jpg"),
      "The owner approval detail leaked the resident's file name or a storage path.");
    const ownerFile = await ownerOpen(ownerA, approvalA, clean);
    assert(ownerFile.storagePath === cleanPath && ownerFile.fileName === `resident-photo-${clean.slice(0, 8)}.jpg`,
      "The owner could not open the resident's clean photo, or got the resident's file name.");
    const ownerNotFound = "OWNER_APPROVAL_EVIDENCE_NOT_FOUND";
    await refuse("An owner opened a photo through another owner's approval", () => ownerOpen(ownerB, approvalA, clean), ownerNotFound);
    await refuse("An owner opened a photo still being scanned", () => ownerOpen(ownerA, approvalA, scanning), ownerNotFound);
    await refuse("An owner opened a photo whose newer version is being scanned", () => ownerOpen(ownerA, approvalA, rescanning), ownerNotFound);
    await refuse("An owner opened another request's photo", () => ownerOpen(ownerA, approvalA, elsewhere), ownerNotFound);
    await refuse("An owner opened this request's photo through an approval for another repair",
      () => ownerOpen(ownerA, otherApprovalId, clean), ownerNotFound);
    await refuse("A resident opened their photo through the owner release", () => ownerOpen(resident, approvalA, clean), ownerNotFound);
    await refuse("Staff opened the photo through the owner release", () => ownerOpen(admin, approvalA, clean), ownerNotFound);
    await db.exec("reset role; savepoint owner_left");
    try {
      await db.query("update public.ownership_interests set effective_to=current_date-1 where owner_entity_id=$1 and property_id=$2",
        [ownerEntityA, propertyId]);
      await refuse("An owner whose ownership ended opened the resident's photo", () => ownerOpen(ownerA, approvalA, clean), ownerNotFound);
      assert((await detailAs(ownerA, approvalA)).evidence.length === 0, "An owner whose ownership ended still listed the photos.");
    } finally {
      await db.exec("reset role; rollback to savepoint owner_left; release savepoint owner_left");
    }

    // ---- 5. The payment detail carries the property's time zone --------------------------------------
    const paymentId = (await db.query("select id from public.payments where organization_id=$1 and tenancy_id=$2 order by created_at limit 1",
      [organizationId, tenancyId])).rows[0]?.id;
    assert(paymentId, "Fixture: the tenancy has no payment.");
    await as(admin);
    const payment = await result("select public.get_payment_detail($1,$2) as result", [organizationId, paymentId]);
    assert(payment.propertyTimeZone === zone && payment.paymentId === paymentId,
      "The payment detail did not carry its property's time zone.");

    // ---- 6. A note written for the resident, shown only once the work is done ------------------------
    const setNote = (user, workOrderId, note, key, org = organizationId) => as(user).then(() => result(
      "select public.set_work_order_resident_note($1,$2,$3,$4) as result", [org, workOrderId, note, key]));
    const residentView = async (id) => (await as(resident), await result(
      "select public.get_resident_maintenance_detail($1) as result", [id]));
    const mailFor = async (id) => (await jobs("maintenance_request_update", resident)).filter((job) => job.payload.requestId === id);
    const versionOf = async (id) => (await db.exec("reset role"),
      (await db.query("select version from public.work_orders where id=$1", [id])).rows[0].version);
    const internal = "Staff only: vendor overbilled, dispute the invoice.";
    const firstNote = "We replaced the leaking valve.\nThe shutoff is now labeled under the heater.";
    await db.exec("reset role");
    await db.query(`update public.organizations set settings=coalesce(settings,'{}'::jsonb)
      ||'{"work_order_completion_evidence_required":"false"}'::jsonb where id=$1`, [organizationId]);

    // 6a. Work still waiting on the owner: the note stays hidden and nothing is sent.
    const savedEarly = await setNote(coordinator, order.workOrderId, `  ${firstNote}  `, "resident-note-0001");
    assert(savedEarly.changed === true && savedEarly.residentNote === firstNote, "Saving a resident note did not trim and store it.");
    const replayNote = await setNote(coordinator, order.workOrderId, firstNote, "resident-note-0001");
    assert(replayNote.changed === true && replayNote.residentNote === firstNote, "Replaying a note did not return the saved response.");
    await refuse("A different note under the same key",
      () => setNote(coordinator, order.workOrderId, "Something else entirely.", "resident-note-0001"), "IDEMPOTENCY_CONFLICT");
    await as(coordinator);
    await db.query(`select public.transition_work_order($1,$2,'complete',null,null,null,null,$3,array[]::uuid[],
      'photo-mail-complete-0001')`, [order.workOrderId, await versionOf(order.workOrderId), internal]);
    await db.exec("reset role");
    const parked = (await db.query("select status from public.work_orders where id=$1", [order.workOrderId])).rows[0].status;
    assert(parked === "awaiting_approval", `Fixture: expected the unapproved order to wait for the owner, got ${parked}.`);
    assert((await residentView(requestId)).completionNote === null && (await mailFor(requestId)).length === 3,
      "The resident saw the note or got mail while the work still waited on the owner.");

    // 6b. Work with no approval step: the note rides on the completion email and shows on the request.
    await as(resident);
    const second = await result(`select public.submit_maintenance_request($1,'appliance','Dishwasher will not drain',
      'Standing water stays in the bottom of the dishwasher after every cycle.','medium',null,'[]'::jsonb,array[]::uuid[],
      'resident-note-request-0001') as result`, [tenancyId]);
    const secondId = second.maintenanceRequestId;
    await as(coordinator);
    const small = await result(`select public.create_and_assign_work_order($1,$2,$3,'Clear the dishwasher drain.',
      null,null,null,null,false,null,'resident-note-order-0001') as result`, [organizationId, secondId, vendorId]);
    assert(small.ownerApprovalStatus !== "pending", "Fixture: a repair with no estimate still needed owner approval.");
    const wo = small.workOrderId;
    await db.query("select public.transition_work_order($1,$2,'accept',null,null,null,null,null,null,'resident-note-accept-01')",
      [wo, await versionOf(wo)]);
    await as(coordinator);
    await db.query("select public.transition_work_order($1,$2,'schedule',null,$3,$4,null,null,null,'resident-note-sched-01')",
      [wo, await versionOf(wo), later(4, 15), later(4, 17)]);
    await as(coordinator);
    await db.query("select public.transition_work_order($1,$2,'start',null,null,null,null,null,null,'resident-note-start-01')",
      [wo, await versionOf(wo)]);
    await setNote(coordinator, wo, firstNote, "resident-note-0002");
    const beforeDone = (await mailFor(secondId)).length;
    await as(coordinator);
    await db.query(`select public.transition_work_order($1,$2,'complete',null,null,null,null,$3,array[]::uuid[],
      'resident-note-complete-01')`, [wo, await versionOf(wo), internal]);
    const secondMail = await mailFor(secondId);
    const done = secondMail.filter((job) => job.payload.stage === "completed");
    assert(secondMail.length === beforeDone + 1 && done.length === 1 && done[0].payload.residentNote === firstNote,
      "The completion email did not carry the note for the resident exactly once.");
    assert(!JSON.stringify(done[0].payload).includes("overbilled"), "The completion email leaked the staff-only completion notes.");
    const view = await residentView(secondId);
    assert(view.completionNote?.note === firstNote && view.completionNote.updatedAt,
      "The resident did not see the note once the work was complete.");
    assert(!JSON.stringify(view).includes("overbilled"), "The resident's request leaked the staff-only completion notes.");
    await db.exec("reset role");
    const staffItem = (await db.query("select private.operator_maintenance_item($1) as result", [secondId])).rows[0].result;
    assert(staffItem.workOrder.residentNote === firstNote && staffItem.workOrder.completionSummary === internal,
      "Staff did not see both the resident note and their own completion notes.");

    // 6c. A changed note after completion is its own email, once; the same text again or a clear is not.
    const noteMail = async () => (await mailFor(secondId)).filter((job) => job.payload.stage === "note");
    const secondNote = "Update: the plumber will return Friday to replace the drain pan.";
    const savedSecond = await setNote(coordinator, wo, secondNote, "resident-note-0003");
    await setNote(coordinator, wo, secondNote, "resident-note-0003");
    const sameAgain = await setNote(coordinator, wo, secondNote, "resident-note-0004");
    const notes = await noteMail();
    assert(savedSecond.changed && sameAgain.changed === false && notes.length === 1 && notes[0].payload.residentNote === secondNote
      && notes[0].idempotency_key.startsWith("ops:"),
      "Changing the note after completion did not email the resident exactly once.");
    assert((await residentView(secondId)).completionNote?.note === secondNote, "The resident did not see the corrected note.");
    const cleared = await setNote(coordinator, wo, "   ", "resident-note-0005");
    assert(cleared.changed && cleared.residentNote === null && (await noteMail()).length === 1
      && (await residentView(secondId)).completionNote === null,
      "Clearing the note emailed the resident or left the old note showing.");
    await db.exec("reset role");
    const noteAudit = (await db.query(`select count(*)::int as n from audit.audit_events
      where resource_id=$1 and action_code='work_order.resident_note_set'`, [wo])).rows[0].n;
    assert(noteAudit === 3, `Expected one audit row per note change, got ${noteAudit}.`);

    await refuse("A resident wrote their own repair note", () => setNote(resident, wo, "I fixed it myself.", "resident-note-0101"),
      "PROPERTY_SCOPE_DENIED");
    await refuse("An owner wrote a repair note", () => setNote(ownerA, wo, "Owner note.", "resident-note-0102"), "PROPERTY_SCOPE_DENIED");
    await refuse("Staff without maintenance access wrote a repair note",
      () => setNote(accountant, wo, "Accounting note.", "resident-note-0103"), "PROPERTY_SCOPE_DENIED");
    await refuse("Another organization wrote a repair note",
      () => setNote(coordinator, wo, "Wrong workspace.", "resident-note-0104", otherOrganizationId), "WORK_ORDER_NOT_FOUND");
    await refuse("A note over 1000 characters", () => setNote(coordinator, wo, "x".repeat(1001), "resident-note-0105"),
      "INVALID_RESIDENT_NOTE");
    await refuse("A note without a usable key", () => setNote(coordinator, wo, "Short key.", "short"), "INVALID_IDEMPOTENCY_KEY");
    await refuse("A signed-out caller wrote a repair note", () => db.exec("reset role; set role anon").then(() => db.query(
      "select public.set_work_order_resident_note($1,$2,'Anonymous.','resident-note-0106')", [organizationId, wo])),
      "permission denied");

    return { firstApprovalEmails: sent.length, visitEmails: booked.length + moved.length,
      staffPhotos: 4, ownerPhotos: residentFiles.length, residentNoteEmails: done.length + notes.length, refusals };
  } finally {
    await db.exec("rollback; reset role");
  }
}
