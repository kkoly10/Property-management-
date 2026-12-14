import { createHash, randomUUID } from "node:crypto";

export async function validateFirstTimeAgreementSigning(db, {
  assert, expectDatabaseError, assertNotifications = false, assertActivity = false, assertDelivery = false, assertRecovery = false,
  assertMoveIn = false, professional = false, namedCoLessee = false, delegatedPreparation = false, jointFirstTime = false,
  assertTerminalRecovery = false, assertSourceReview = false, assertExpiredReissue = false, fixtureNamespace = "",
  jointBrowserSourceSha256, applicationPdfReview,
}) {
  await db.exec("reset role");
  const owner = applicationPdfReview?.ownerId ?? randomUUID();
  const renter = randomUUID();
  const outsider = randomUUID();
  const prefix = fixtureNamespace + (applicationPdfReview ? `application-pdf-${randomUUID().slice(0,8)}-`
    : jointBrowserSourceSha256 ? `joint-first-time-${randomUUID().slice(0,8)}-`
    : assertExpiredReissue ? "expired-reissue-" : assertTerminalRecovery ? "terminal-recovery-" : jointFirstTime ? "joint-first-time-"
      : delegatedPreparation ? "delegated-" : namedCoLessee ? "co-lessee-" : professional ? "professional-" : "");
  if (jointBrowserSourceSha256 && (!jointFirstTime || !/^[a-f0-9]{64}$/.test(jointBrowserSourceSha256))) {
    throw new Error("The joint browser seed requires a synthetic PDF digest and two first-time renters.");
  }
  if (applicationPdfReview && !professional) throw new Error("Application PDF review requires a prepared professional application.");
  if (assertExpiredReissue && (!jointFirstTime || jointBrowserSourceSha256 || applicationPdfReview)) {
    throw new Error("Expiry and reissue require two first-time renter slots and no browser setup.");
  }
  const coLessee = namedCoLessee || jointFirstTime ? randomUUID() : null;
  const coLesseeEmail = `${prefix}additional-renter@example.test`;
  const coLesseeMember = { firstName:"Other", lastName:"Renter", email:coLesseeEmail, phoneE164:"",
    primaryContact:false, financiallyResponsible:true };
  const email = `${prefix}first-time-renter@example.test`;
  if (!applicationPdfReview) await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now()),($3,$4,now())",
    [owner, `${prefix}signing-owner@example.test`, outsider, `${prefix}wrong-account@example.test`]);
  if (coLessee && !jointFirstTime) await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [coLessee,coLesseeEmail]);
  const rpc = async (sql, values = []) => (await db.query("select public." + sql + " as result", values)).rows[0].result;
  const role = async (databaseRole, actor, aal = "aal1") => {
    await db.exec("reset role; set role " + databaseRole);
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal',$2,false),set_config('request.jwt.claims','',false)",
      [actor ?? "", aal]);
  };
  const operator = () => role("authenticated", owner, "aal2");
  const service = () => role("service_role");
  await service();
  const { organizationId } = await rpc("create_organization_as_actor($1,'Signing Fixture',$2,$3,'US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',$4)", [owner, `${prefix}signing-fixture`, professional ? "property_manager" : "self_managing", randomUUID()]);
  await operator();
  const selfManagingUnit = () => rpc("create_homeowner_rental($1,$2::jsonb,$3)", [organizationId, JSON.stringify({
    property: { kind: "new", accountingBookId: null, legalName: "Signing Fixture Owner", entityType: "individual",
      name: "Signing House", addressLine1: "45 Fixture Road", addressLine2: "", locality: "Richmond",
      subdivisionCode: "VA", postalCode: "23220", countryCode: "US", timeZone: "America/New_York" },
    space: { name: "Suite", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private",
      kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
  }), randomUUID()]);
  const professionalUnit = async () => {
    const book = await rpc("create_operating_entity_and_book($1,'Professional signing fixture LLC','Signing','US','company','USD','Signing book',$2)", [organizationId, randomUUID()]);
    const property = await rpc("create_property($1,$2,$3,'US_NATIONAL','Signing House','multifamily','45 Fixture Road',null,'Richmond','VA','23220','US','America/New_York',$4)",
      [organizationId, book.operatingEntityId, book.accountingBookId, randomUUID()]);
    const unit = await rpc("create_unit($1,$2,null,'Suite','Apartment',1,1,700,$3)", [organizationId,property.propertyId,randomUUID()]);
    return { unitId: unit.unitId, propertyId: property.propertyId };
  };
  const { unitId, propertyId } = await (professional ? professionalUnit() : selfManagingUnit());
  await db.exec("reset role");
  const { rows: [{ start, end }] } = await db.query("select (current_date+10)::text as start,(current_date+180)::text as end");
  const [listing, seededApplication, doc, oldVersion, version, agreement] = Array.from({ length: 6 }, () => randomUUID());
  let application = seededApplication;
  let applicationVersion = 1;
  if (professional) {
    const [photo, photoVersion] = [randomUUID(),randomUUID()];
    await db.query("insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by) values($1,$2,$3,$4,'rental_listing_photo','Professional application photo',$5)", [photo,organizationId,propertyId,unitId,owner]);
    await db.query("insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status) values($1,$2,$3,1,'private-documents',$4,'image/jpeg',100,$5,'photo.jpg',$6,'clean')",
      [photoVersion,organizationId,photo,`organizations/${organizationId}/unit/${unitId}/${photoVersion}/photo.jpg`,"a".repeat(64),owner]);
    await operator();
    const listed = await rpc("save_rental_listing($1,$2,0,$3::jsonb,$4)", [organizationId,unitId,JSON.stringify({ title:"Professional application fixture",
      summary:"Professional listing for a verified contact application.",rentAmountMinor:100000,availableOn:start,visibility:"unlisted",
      photos:[{ documentVersionId:photoVersion, altText:"Fixture photo" }] }),randomUUID()]);
    await rpc("set_rental_listing_status($1,$2,$3,'published',$4)", [organizationId,listed.listingId,listed.version,randomUUID()]);
    await service();
    assert((await rpc("get_public_rental_listing($1)", [listed.publicId])).canApply === true, "Professional listing did not advertise supported application intake.");
    const op = randomUUID();
    const submission = await rpc("submit_public_rental_application($1,'Test','Applicant',$2,$3,'12 months','', $4,'en-US',$5)",
      [listed.publicId,email,start,"d".repeat(64),op]);
    assert(submission.accepted === true,"Professional contact application was not admitted.");
    const job = await rpc("locate_rental_fast_mail('application',$1,$2,$3)", [listed.publicId,email,op]);
    const [verification] = (await rpc("claim_rental_fast_notification_job($1,'professional-application-verification')", [job])).jobs;
    assert((await rpc("verify_public_rental_application($1)", [verification.payload.verificationToken])).verified, "Professional contact application did not verify.");
    await db.exec("reset role");
    const admitted = (await db.query(`select a.id,a.status,a.version,
      exists(select 1 from private.rental_application_evidence_packets e where e.application_id=a.id) as evidence,
      exists(select 1 from private.notification_jobs j where j.organization_id=a.organization_id and j.recipient_user_id=$3
        and j.template_code='message_rental_application_received' and j.payload->>'applicationReference'=a.public_reference) as alerted
      from public.rental_applications a where a.organization_id=$1 and a.unit_id=$2`, [organizationId,unitId,owner])).rows[0];
    assert(admitted?.status === "submitted" && !admitted.evidence && admitted.alerted,
      "Verified professional application did not stay contact-only and route to the accountable owner.");
    application = admitted.id;
    applicationVersion = admitted.version;
  } else {
  await db.query(`insert into public.rental_listings(id,organization_id,property_id,unit_id,title,rent_amount_minor,currency_code,
    available_on,country_code) values($1,$2,$3,$4,'Signing house',100000,'USD',$5,'US')`, [listing, organizationId, propertyId, unitId, start]);
  await db.query(`insert into public.rental_applications(id,public_reference,organization_id,listing_id,property_id,unit_id,
    first_name,last_name,email,desired_move_in_on,listing_title_snapshot,listing_rent_amount_minor,currency_code,
    listing_available_on,status,verified_at) values($1,'APP-A712C3DE9901',$2,$3,$4,$5,'Test','Applicant',$6,$7,
      'Signing house',100000,'USD',$7,'submitted',now())`, [seededApplication, organizationId, listing, propertyId, unitId, email, start]);
  }
  await db.query(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
    values($1,$2,$3,$4,'rental_agreement_source','Signing fixture PDF',$5)`, [doc, organizationId, propertyId, unitId, owner]);
  const sha = applicationPdfReview?.sourceSha256 ?? jointBrowserSourceSha256 ?? "c".repeat(64);
  const addVersion = (id, number, { documentId = doc, rentalId = unitId, status = "clean", digest = sha,
    sizeBytes = applicationPdfReview?.sourceSizeBytes ?? 100 } = {}) => db.query(`insert into public.document_versions(id,organization_id,document_id,version_number,
    storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values($1,$2,$3,$4,'private-documents',$5,'application/pdf',$9,$6,'agreement.pdf',$7,$8)`,
  [id, organizationId, documentId, number, `organizations/${organizationId}/unit/${rentalId}/${id}/agreement.pdf`, digest, owner, status, sizeBytes]);
  // These are file quarantine-result fixtures. They do not certify a provider.
  await addVersion(oldVersion, 1);
  await addVersion(version, 2);
  const sourcePath = `organizations/${organizationId}/unit/${unitId}/${version}/agreement.pdf`;
  const readSources = () => rpc("get_rental_application_agreement_sources($1,$2)", [organizationId,application]);
  if (assertSourceReview) {
    const [sibling, siblingDocument, quarantinedDocument] = Array.from({ length: 3 }, () => randomUUID());
    await db.query("insert into public.units(id,organization_id,property_id,unit_code) values($1,$2,$3,'Sibling rental')",
      [sibling,organizationId,propertyId]);
    await db.query(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values($1,$2,$3,$4,'rental_agreement_source','Sibling PDF',$5),($6,$2,$3,$7,'rental_agreement_source','Quarantined PDF',$5)`,
    [siblingDocument,organizationId,propertyId,sibling,owner,quarantinedDocument,unitId]);
    await addVersion(randomUUID(), 1, { documentId:siblingDocument, rentalId:sibling });
    await addVersion(randomUUID(), 1, { documentId:quarantinedDocument });
    await addVersion(randomUUID(), 2, { documentId:quarantinedDocument, status:"quarantined" });
    await db.query("insert into storage.objects(bucket_id,name) values('private-documents',$1)", [sourcePath]);
  }
  const preparer = delegatedPreparation ? randomUUID() : null;
  if (preparer) {
    await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'delegated-preparer@example.test',now())", [preparer]);
    const membership = (await db.query("insert into public.organization_memberships(organization_id,user_id,role_code,status) values($1,$2,'leasing_agent','active') returning id", [organizationId,preparer])).rows[0].id;
    await db.query("insert into public.membership_property_scopes(organization_id,membership_id,property_id) values($1,$2,$3)", [organizationId,membership,propertyId]);
    await role("authenticated",preparer);
    const access = await rpc("get_professional_rental_unit_access($1,$2)", [organizationId,unitId]);
    assert(access.canPrepareApplication && !access.canManageListing, "Scoped staff did not receive distinct preparation authority.");
  } else {
    await operator();
  }
  let prepared = await rpc("prepare_rental_application_lease($1,$2,$3,$4)", [organizationId, application, applicationVersion, randomUUID()]);
  const getDraft = () => rpc("get_homeowner_lease_episode($1,$2,$3,null,false)", [organizationId, unitId, prepared.setupId]);
  const save = (current, changes) => rpc("save_homeowner_lease_episode($1,$2,$3,$4,$5::jsonb,$6)",
    [organizationId, unitId, prepared.setupId, current.revision, JSON.stringify({ ...current.draft, ...changes }), randomUUID()]);
  if (preparer) {
    const delegated = await save(await getDraft(), { rentAmount:"1050.00" });
    const status = () => rpc("get_professional_application_preparation_access($1,$2,array[$3::uuid])", [organizationId,unitId,application]);
    assert((await status())[0].canContinue && !(await status())[0].canIssue, "Staff preparation was not separate from a signing grant.");
    await expectDatabaseError(() => rpc("get_rental_application_signing_setup($1,$2)", [organizationId,application]), "APPLICATION_SIGNING_SETUP_UNAVAILABLE");
    if (assertSourceReview) await expectDatabaseError(readSources, "APPLICATION_SIGNING_SETUP_UNAVAILABLE");
    const operation = randomUUID();
    const takeover = (key = operation, expected = prepared.applicationVersion) => rpc("take_over_professional_application_preparation($1,$2,$3,$4)",
      [organizationId,application,expected,key]);
    const expected = prepared.applicationVersion;
    await expectDatabaseError(() => takeover(), "APPLICATION_PREPARATION_TRANSFER_DENIED");
    await operator();
    assert((await status())[0].canTakeOver && !(await status())[0].canContinue, "The owner could not identify the delegated draft awaiting review.");
    await expectDatabaseError(() => getDraft(), "SETUP_NOT_FOUND");
    const transferred = await takeover();
    const replay = await takeover(operation, expected);
    assert(transferred.setupId===prepared.setupId && transferred.setupRevision===delegated.revision+1
      && transferred.applicationVersion===expected+1 && replay.setupRevision===transferred.setupRevision,
    "Owner takeover did not retain the exact setup and stable replay receipt.");
    prepared = transferred;
    assert((await getDraft()).draft.rentAmount==="1050.00" && (await status())[0].canIssue,
      "Owner takeover lost staff-entered draft terms or retained the wrong authority.");
    await role("authenticated",preparer);
    await expectDatabaseError(() => getDraft(), "SETUP_NOT_FOUND");
    await expectDatabaseError(() => save(delegated,{ rentAmount:"900.00" }), "SETUP_NOT_FOUND");
    await operator();
  }
  if (professional) {
    await expectDatabaseError(() => rpc("get_homeowner_lease_episode($1,$2,null,null,true)", [organizationId,unitId]), "SETUP_NOT_FOUND");
    const sources = await readSources();
    assert(sources.unit.id===unitId && sources.documents.length===1 && sources.documents[0].id===version,
      "Professional application did not resolve its exact current source without older versions.");
    if (assertSourceReview) {
      const [source] = sources.documents;
      assert(source.documentId===doc && Object.keys(source).sort().join(",")==="documentId,filename,id,propertyId,title,unitId,version",
        "Source review must project its exact parent and version while omitting storage credentials.");
      const downloadVersion = () => db.query(`select storage_path from public.document_versions
        where id=$1 and document_id=$2 and upload_status='clean'`, [source.id,source.documentId]);
      const downloadObject = () => db.query("select name from storage.objects where bucket_id='private-documents' and name=$1", [sourcePath]);
      assert((await downloadVersion()).rows[0]?.storage_path===sourcePath && (await downloadObject()).rows[0]?.name===sourcePath,
        "The signing owner could not access the exact PDF through the existing document and Storage policies.");
      await role("authenticated", outsider, "aal2");
      await expectDatabaseError(readSources, "ORGANIZATION_SCOPE_DENIED");
      assert((await downloadVersion()).rows.length===0 && (await downloadObject()).rows.length===0,
        "An outsider obtained the source at the exact known document/version locator.");
      await operator();
    }
  }
  let draft = await save(await getDraft(), { endDate: end, startDate: start, firstChargeDueDate: start,
    rentAmount: "1000.00", openingBalance: "0", documentVersionId: "", occupancy: "future" });
  if (applicationPdfReview) {
    if (jointFirstTime) draft = await save(draft,{ members:[draft.draft.members[0],coLesseeMember] });
    const [alternateDocument, alternateVersion] = [randomUUID(),randomUUID()];
    await db.exec("reset role");
    await db.query(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values($1,$2,$3,$4,'rental_agreement_source','Alternate signing fixture PDF',$5)`,
    [alternateDocument, organizationId, propertyId, unitId, owner]);
    await addVersion(alternateVersion, 1, { documentId: alternateDocument, digest: applicationPdfReview.alternateSha256,
      sizeBytes: applicationPdfReview.alternateSizeBytes });
    return { organizationId, unitId, applicationId: application, setupId: prepared.setupId, setupRevision: draft.revision, sources: [
      { documentId: doc, versionId: version, sha, sourcePath },
      { documentId: alternateDocument, versionId: alternateVersion, sha: applicationPdfReview.alternateSha256,
        sourcePath: `organizations/${organizationId}/unit/${unitId}/${alternateVersion}/agreement.pdf` },
    ] };
  }
  const send = (selected = version, revision = draft.revision, id = agreement) => rpc(
    "send_rental_application_agreement($1,$2,$3,$4,$5,$6,$7,14,true,true)",
    [organizationId, application, prepared.setupId, prepared.applicationVersion, revision, id, selected],
  );
  if (coLessee) {
    if (jointFirstTime) {
      draft = await save(draft,{ members:[draft.draft.members[0],{ ...coLesseeMember,email:`${prefix}signing-owner@example.test` }] });
      await expectDatabaseError(() => send(), "INVALID_AGREEMENT_PARTIES");
    }
    draft = await save(draft,{ members:[draft.draft.members[0],coLesseeMember] });
    const terms = await rpc("get_rental_application_signing_setup($1,$2)", [organizationId,application]);
    assert(terms.requiredRenterEmails.length===2 && terms.requiredRenterEmails.includes(coLesseeEmail)
      && terms.requiredRenterEmails.includes(email), "Approved terms did not expose the exact required renter set to the owner.");
  }
  await expectDatabaseError(() => send(oldVersion), "AGREEMENT_SOURCE_UNAVAILABLE");
  await expectDatabaseError(() => send(version, draft.revision - 1), "APPLICATION_SIGNING_SETUP_CHANGED");
  await expectDatabaseError(() => rpc("issue_rental_application_agreement($1,$2,$3,$4,$5,$6,14,true)",
    [organizationId, application, prepared.setupId, prepared.applicationVersion, randomUUID(), version]), "permission denied");
  assert((await send()).status==="open" && (await send()).replayed, "First-time issue was not durable and idempotent.");
  assert((await rpc("get_rental_agreement($1,$2)", [agreement, organizationId])).requiredCount===(coLessee ? 3 : 2),
    "An unclaimed renter disappeared from the signature requirements.");
  await expectDatabaseError(() => save(draft, { rentAmount: "1075.00" }), "APPLICATION_AGREEMENT_TERMS_LOCKED");
  await db.exec("reset role");
  await expectDatabaseError(() => addVersion(randomUUID(), 3), "APPLICATION_AGREEMENT_PDF_LOCKED");
  const invitations = async (id = agreement) => (await db.query(`select j.id as job_id,j.payload->>'signingInvitationToken' as token,
    c.token_hash as digest,j.recipient_address as address,j.payload ? 'applicationReference' as references_application
    ${jointFirstTime ? ",c.id as slot_id" : ""}
    from private.rental_agreement_signer_claims c join private.notification_jobs j on j.id=c.notification_job_id
    where c.agreement_id=$1 ${jointFirstTime ? "order by c.is_primary desc" : ""}`, [id])).rows;
  const invites = await invitations();
  const [invite, coInvite] = invites;
  assert(invite.address===email && invite.digest===createHash("sha256").update(invite.token).digest("hex"),
    "Invitation delivery did not bind the exact scoped credential.");
  if (coLessee && !jointFirstTime) {
    const notice = (await db.query(`select j.id,j.payload from private.notification_jobs j
      where j.organization_id=$1 and j.recipient_user_id=$2 and j.template_code='rental_agreement_co_lessee_requested'`, [organizationId,coLessee])).rows[0];
    assert(notice?.payload.agreementId===agreement && Object.keys(notice.payload).length===1,
      "The co-lessee did not receive an account-scoped notice without claim material.");
    const queued = (await db.query("select private.claim_notification_job_batch('email',1,'co-lessee-notice-check',$1,true) as result", [notice.id])).rows[0].result;
    assert(queued.jobs.length===1 && queued.jobs[0].recipientUserId===coLessee && queued.jobs[0].recipientAddress===coLesseeEmail,
      "The queued notice did not retain exact named co-lessee scope.");
    await role("authenticated",coLessee);
    assert((await rpc("get_rental_agreement($1,null)", [agreement])).myCapacity==="lessee", "The co-lessee could not open their exact agreement.");
    await expectDatabaseError(() => rpc("claim_rental_application_agreement($1)", [agreement]), "AGREEMENT_CLAIM_UNAVAILABLE");
  }
  const readDelivery = (org = organizationId, id = agreement) =>
    rpc("get_rental_agreement_invitation_delivery($1,$2)", [org, id]);
  const resendCo = (slot = coInvite?.slot_id, operation = randomUUID()) =>
    rpc("resend_rental_agreement_signer_invitation($1,$2,$3,$4)", [organizationId,agreement,operation,slot]);
  if (assertExpiredReissue) {
    const readAgreement = (id = agreement) => rpc("get_rental_agreement($1,$2)", [id,organizationId]);
    const readSetup = () => rpc("get_rental_application_signing_setup($1,$2)", [organizationId,application]);
    const openInvitation = (digest) => rpc("begin_rental_application_signer_access($1,false)", [digest]);
    const retained = async (id = agreement) => (await db.query(`select a.source_version_id,a.source_sha256,a.evidence_sha256,
      l.approved_setup_revision,l.approved_terms_sha256,
      (select coalesce(jsonb_agg(to_jsonb(s) order by s.user_id),'[]'::jsonb)
        from private.rental_agreement_signatures s where s.agreement_id=a.id) signatures,
      (select count(*)::int from private.rental_agreement_filings f where f.agreement_id=a.id) filings,
      (select count(*)::int from audit.audit_events e where e.resource_id=a.id and e.action_code='rental_agreement.issued') issue_audits,
      (select count(*)::int from private.outbox_events e where e.aggregate_id=a.id and e.event_type='rental_agreement.issued') issue_events
      from private.rental_agreements a join private.rental_agreement_application_links l on l.agreement_id=a.id
      where a.id=$1 and a.organization_id=$2 and l.setup_id=$3`, [id,organizationId,prepared.setupId])).rows[0];

    await service();
    const partial = await rpc("sign_rental_agreement($1,$2,$3,$4,'Fixture landlord','esign_consent@1.0.0#260463bcf84a7827',true,true)",
      [owner,agreement,version,sha]);
    assert(partial.status==="open" && partial.capacity==="landlord", "A partial signature must leave both renter slots outstanding.");
    await db.exec("reset role");
    const original = await retained();
    assert(original.signatures.length===1 && original.filings===0 && original.evidence_sha256===null,
      "The original envelope was already executed or filed.");

    // Shorten only this disposable envelope and its pending claims, then let PostgreSQL's clock pass the new deadline.
    const { rows: [deadline] } = await db.query(`update private.rental_agreements
      set expires_at=clock_timestamp()+interval '250 milliseconds' where id=$1 returning expires_at`, [agreement]);
    await db.query("update private.rental_agreement_signer_claims set expires_at=$2 where agreement_id=$1", [agreement,deadline.expires_at]);
    await db.query("select pg_sleep(0.3)");
    await service();
    assert(invites.length===2 && await openInvitation(invite.digest)===null && await openInvitation(coInvite.digest)===null,
      "An expired pending invitation still resolved the original claim.");
    await operator();
    const expired = await readAgreement();
    const recovery = await readDelivery();
    const setup = await readSetup();
    assert(expired.status==="expired" && expired.signedCount===1 && expired.requiredCount===3
      && recovery.reissue?.applicationId===application && recovery.reissue.unitId===unitId && !recovery.resendEligible
      && setup.setupId===prepared.setupId && setup.setupRevision===draft.revision && setup.agreementId===null,
    "The expired partial signature or its exact recoverable application draft disappeared.");
    await expectDatabaseError(() => resendCo(), "AGREEMENT_INVITATION_NOT_OPEN");

    const [replacement, replacementVersion] = [randomUUID(), randomUUID()];
    const replacementSha = "e".repeat(64);
    const reviewed = await save(draft, { rentAmount:"1075.00" });
    await db.exec("reset role");
    await addVersion(replacementVersion, 3, { digest:replacementSha });
    await operator();
    const current = await readSetup();
    assert(current.setupRevision===reviewed.revision && current.terms.rentAmount==="1075.00" && current.agreementId===null,
      "Recovery could not read the new signed terms at the exact reviewed draft revision.");
    await expectDatabaseError(() => send(replacementVersion, draft.revision, replacement), "APPLICATION_SIGNING_SETUP_CHANGED");
    await expectDatabaseError(() => send(version, reviewed.revision, replacement), "AGREEMENT_SOURCE_UNAVAILABLE");
    const issue = () => send(replacementVersion, reviewed.revision, replacement);
    const fresh = await issue();
    const replay = await issue();
    const opened = await readAgreement(replacement);
    assert(fresh.agreementId===replacement && fresh.status==="open" && !fresh.replayed && replay.agreementId===replacement && replay.replayed
      && (await readSetup()).agreementId===replacement && opened.sourceVersionId===replacementVersion
      && opened.sourceSha256===replacementSha && opened.requiredCount===3 && opened.signedCount===0,
    "The replacement failed to pin the new PDF, replay once, or reset each signature requirement.");

    await db.exec("reset role");
    const replacementInvites = await invitations(replacement);
    assert(replacementInvites.length===2 && replacementInvites.every((next, index) => next.address===invites[index].address
      && next.digest===createHash("sha256").update(next.token).digest("hex")
      && invites.every((old) => old.slot_id!==next.slot_id && old.job_id!==next.job_id && old.digest!==next.digest)),
    "The replacement did not create one independent invitation per required renter.");
    const replacementEvidence = await retained(replacement);
    assert(JSON.stringify(await retained())===JSON.stringify(original) && JSON.stringify(await invitations())===JSON.stringify(invites)
      && replacementEvidence.approved_setup_revision===reviewed.revision
      && replacementEvidence.approved_terms_sha256!==original.approved_terms_sha256
      && replacementEvidence.signatures.length===0 && replacementEvidence.filings===0
      && replacementEvidence.issue_audits===1 && replacementEvidence.issue_events===1,
    "Reissue overwrote the original partial evidence or created duplicate replacement effects.");
    await service();
    for (const slot of replacementInvites) {
      const pending = await openInvitation(slot.digest);
      assert(pending.agreementId===replacement && pending.expectedEmail===slot.address,
        "A replacement capability linked to the wrong agreement or named address.");
    }
    assert(await openInvitation(coInvite.digest)===null, "Issuing the replacement reactivated the expired credential.");
    await db.exec("reset role");
    return { expiredPartialSignatures: expired.signedCount, requiredParties: opened.requiredCount,
      replacementSignatures: opened.signedCount, replacementInvitations: replacementInvites.length,
      replacementIssueAudits: replacementEvidence.issue_audits, replacementIssueEvents: replacementEvidence.issue_events,
      freshReviewedApplicationReissue: true, priorEvidenceUnchanged: true, expiredInvitationsDenied: true };
  }
  if (jointFirstTime) {
    assert(invites.length===2 && coInvite.address===coLesseeEmail && coInvite.digest!==invite.digest
      && coInvite.digest===createHash("sha256").update(coInvite.token).digest("hex")
      && invite.references_application && !coInvite.references_application,
    "The second renter did not get a different credential scoped to their own address.");
    await service();
    if (jointBrowserSourceSha256) {
      const signed = await rpc("sign_rental_agreement($1,$2,$3,$4,'Fixture landlord','esign_consent@1.0.0#260463bcf84a7827',true,true)",
        [owner,agreement,version,sha]);
      assert(signed.status==="open" && signed.capacity==="landlord", "The browser fixture must start after only the landlord has signed.");
      return { agreementId:agreement, organizationId, sourceVersionId:version, sha,
        sourcePath,
        invitations:[{ email, token:invite.token },{ email:coLesseeEmail, token:coInvite.token }] };
    }
    assert(await rpc("locate_rental_fast_mail('agreement',$1,null,null)", [agreement])===invite.job_id,
      "The primary fast path selected a different renter's invitation.");
    assert((await rpc("begin_rental_application_signer_access($1,true)", [invite.digest])).expectedEmail===email
      && (await rpc("begin_rental_application_signer_access($1,true)", [coInvite.digest])).expectedEmail===coLesseeEmail
      && (await rpc("begin_rental_application_signer_access($1,true)", [coInvite.digest])).throttled,
    "Each exact address did not have its own authentication throttle.");
    await role("authenticated",outsider,"aal2");
    await expectDatabaseError(() => readDelivery(), "ORGANIZATION_SCOPE_DENIED");
    await expectDatabaseError(() => resendCo(), "ORGANIZATION_SCOPE_DENIED");
    await role("authenticated",owner);
    await expectDatabaseError(() => resendCo(), "MFA_REQUIRED");
    await operator();
    const delivery = await readDelivery();
    assert(delivery.additional.length===1 && delivery.additional[0].slotId===coInvite.slot_id
      && delivery.additional[0].email===coLesseeEmail && delivery.additional[0].resendEligible
      && Object.keys(delivery.additional[0]).sort().join(",")==="email,resendEligible,slotId,state",
    "The issuing owner did not receive the exact additional renter's recovery state.");
    await expectDatabaseError(() => resendCo(invite.slot_id), "AGREEMENT_FORBIDDEN");
    await expectDatabaseError(() => resendCo(randomUUID()), "AGREEMENT_FORBIDDEN");
    await expectDatabaseError(() => resendCo(), "AGREEMENT_INVITATION_RESEND_COOLDOWN");
    await db.exec("reset role");
    await db.query("update private.notification_jobs set created_at=now()-interval '6 minutes' where id=$1", [coInvite.job_id]);
    await operator();
    const operation = randomUUID();
    const rotated = await resendCo(coInvite.slot_id,operation);
    const replayed = await resendCo(coInvite.slot_id,operation);
    assert(!rotated.replayed && replayed.replayed && rotated.notificationJobId===replayed.notificationJobId
      && rotated.slotId===coInvite.slot_id && replayed.slotId===coInvite.slot_id,
      "The exact additional invitation did not replay recovery safely.");
    await db.exec("reset role");
    const { rows: [replacement] } = await db.query(`select c.token_hash as digest,j.recipient_address as address,
      j.payload ? 'applicationReference' as references_application,
      old.status='canceled' and not (old.payload ? 'signingInvitationToken') as superseded
      from private.rental_agreement_signer_claims c join private.notification_jobs j on j.id=c.notification_job_id
      join private.notification_jobs old on old.id=$2
      where c.id=$1 and j.id=$3`, [coInvite.slot_id,coInvite.job_id,rotated.notificationJobId]);
    assert(replacement.address===coLesseeEmail && replacement.superseded
      && !replacement.references_application && replacement.digest!==coInvite.digest,
      "Recovery changed the recipient or kept the replaced invitation credential.");
    await service();
    assert(await rpc("begin_rental_application_signer_access($1,false)", [coInvite.digest])===null
      && (await rpc("begin_rental_application_signer_access($1,false)", [invite.digest])).expectedEmail===email
      && (await rpc("begin_rental_application_signer_access($1,true)", [replacement.digest])).expectedEmail===coLesseeEmail,
    "Recovery of one slot changed another invitation or left a stale credential live.");
    await db.exec("reset role; begin");
    try {
      await operator();
      await rpc("close_pending_rental_agreement($1,'void',$2)", [agreement,organizationId]);
      await db.exec("reset role");
      const { rows: closed } = await db.query(`select j.recipient_address,j.payload
        from private.outbox_events e join private.notification_jobs j
          on j.organization_id=e.organization_id and j.idempotency_key like 'rental-event:'||e.id::text||':pending-applicant%'
        where e.organization_id=$1 and e.aggregate_id=$2 and e.event_type='rental_agreement.void'`, [organizationId,agreement]);
      assert(closed.map(job=>job.recipient_address).sort().join(",")===[email,coLesseeEmail].sort().join(",")
        && closed.every(job=>Object.keys(job.payload).length===0),
      "Closing the agreement did not independently and privately notify each pending renter.");
    } finally {
      await db.exec("rollback; reset role");
    }
  }
  if (assertDelivery) {
    await operator();
    const queued = await readDelivery();
    assert(queued.agreementId===agreement && queued.state==="queued" && queued.reissue===null
      && Object.keys(queued).sort().join(",")===(assertRecovery ? "agreementId,reissue,resendEligible,state" : "agreementId,reissue,state")
      && (!assertRecovery || queued.resendEligible===true),
      "Expected the exact invite to expose queue status without recipient or credential fields.");
    await expectDatabaseError(() => readDelivery(null), "AGREEMENT_FORBIDDEN");
    await expectDatabaseError(() => readDelivery(organizationId, randomUUID()), "AGREEMENT_FORBIDDEN");
    await role("authenticated", outsider);
    await expectDatabaseError(() => readDelivery(), "ORGANIZATION_SCOPE_DENIED");

    await db.exec("reset role; begin");
    try {
      await db.query("update private.notification_jobs set status='failed' where id=$1", [invite.job_id]);
      await operator();
      assert((await readDelivery()).state==="delayed", "A queue failure awaiting retry was shown as permanent.");
      await db.exec("reset role");
      await db.query("update private.notification_jobs set status='dead_letter' where id=$1", [invite.job_id]);
      await operator();
      assert((await readDelivery()).state==="failed", "An exhausted queue job did not show failure.");
      await db.exec("reset role");
      const providerId = randomUUID();
      await db.query("update private.notification_jobs set status='queued' where id=$1", [invite.job_id]);
      await db.query(`insert into private.notification_deliveries(notification_job_id,provider_code,provider_message_id,status)
        values($1,'relay',$2,'accepted')`, [invite.job_id, providerId]);
      await operator();
      assert((await readDelivery()).state==="accepted", "Provider acceptance was not distinguished from delivery.");
      for (const [index, receipt, state] of [[1, "delayed", "delayed"], [2, "delivered", "delivered"], [3, "bounced", "failed"]]) {
        await service();
        assert(await rpc("record_resend_notification_event($1,$2,$3,$4)",
          [`msg_${randomUUID()}`, providerId, receipt, `2026-01-01T00:00:0${index}Z`]),
        "The local provider receipt could not be recorded.");
        await operator();
        assert((await readDelivery()).state===state, `The exact invite did not reflect provider receipt ${receipt}.`);
      }
      await db.exec("reset role");
      await db.query("update private.notification_jobs set payload=jsonb_set(payload,'{agreementId}',to_jsonb($2::text)) where id=$1",
        [invite.job_id, randomUUID()]);
      await db.query(`update private.rental_agreements set issued_at=now()-interval '2 days',expires_at=now()-interval '1 day'
        where id=$1`, [agreement]);
      await operator();
      const expired = await readDelivery();
      assert(expired.state===null && expired.reissue.applicationId===application && expired.reissue.unitId===unitId
        && (!assertRecovery || expired.resendEligible===false)
        && Object.keys(expired.reissue).sort().join(",")==="applicationId,unitId",
        "An unrelated job was correlated, or the expired invitation lost its exact authorized application return.");
    } finally {
      await db.exec("rollback; reset role");
    }
  }
  let activeDigest = invite.digest;
  const resend = (operationId = randomUUID()) => rpc("resend_rental_agreement_invitation($1,$2,$3)",
    [organizationId, agreement, operationId]);
  if (assertRecovery) {
    await role("anon");
    await expectDatabaseError(() => resend(), "permission denied");
    await role("authenticated", outsider, "aal2");
    await expectDatabaseError(() => resend(), "ORGANIZATION_SCOPE_DENIED");
    await role("authenticated", owner);
    await expectDatabaseError(() => resend(), "MFA_REQUIRED");
    await operator();
    await expectDatabaseError(() => resend(), "AGREEMENT_INVITATION_RESEND_COOLDOWN");
    let previous = invite.job_id;
    for (let attempt=0; attempt<3; attempt++) {
      await db.exec("reset role");
      await db.query("update private.notification_jobs set created_at=now()-interval '6 minutes' where id=$1", [previous]);
      await operator();
      const operationId = randomUUID();
      const updated = await resend(operationId);
      const replay = await resend(operationId);
      assert(updated.agreementId===agreement && !updated.replayed && replay.replayed
        && updated.notificationJobId===replay.notificationJobId && updated.notificationJobId!==previous,
        "Retry rotated the exact agreement a second time.");
      await db.exec("reset role");
      const { rows: [mail] } = await db.query(`select j.id,j.recipient_address,j.payload->>'signingInvitationToken' token,
        j.payload->>'agreementId' agreement_id,c.token_hash,
        c.expires_at=a.expires_at and (j.payload->>'expiresAt')::timestamptz=a.expires_at as keeps_expiry,
        old.status='canceled' and not (old.payload ? 'signingInvitationToken') as replaced
        from private.rental_agreement_signer_claims c join private.notification_jobs j on j.id=c.notification_job_id
        join private.rental_agreements a on a.id=c.agreement_id
        join private.notification_jobs old on old.id=$2 where c.agreement_id=$1
        ${jointFirstTime ? "and c.is_primary" : ""}`, [agreement, previous]);
      assert(mail.id===updated.notificationJobId && mail.recipient_address===email && mail.agreement_id===agreement
        && mail.replaced && mail.keeps_expiry && mail.token_hash!==activeDigest
        && mail.token_hash===createHash("sha256").update(mail.token).digest("hex"),
        "Resend did not supersede the previous job with the original verified recipient, deadline, and exact agreement.");
      await service();
      assert((await rpc("begin_rental_application_signer_access($1,false)", [activeDigest]))===null,
        "A replaced invitation still resolved access.");
      previous = mail.id;
      activeDigest = mail.token_hash;
    }
    await db.exec("reset role");
    await db.query("update private.notification_jobs set created_at=now()-interval '6 minutes' where id=$1", [previous]);
    await operator();
    await expectDatabaseError(() => resend(), "AGREEMENT_INVITATION_RESEND_LIMIT");
  }
  const sign = (actor, name, intent = true) => rpc("sign_rental_agreement($1,$2,$3,$4,$5,'esign_consent@1.0.0#260463bcf84a7827',true,$6)",
    [actor, agreement, version, sha, name, intent]);
  await service();
  assert((await rpc("begin_rental_application_signer_access($1,not $2::boolean)", [activeDigest,jointFirstTime])).agreementId===agreement
    && (await rpc("begin_rental_application_signer_access($1,true)", [activeDigest])).throttled,
  "The invitation did not resolve the exact pending signer with a send throttle.");
  assert((await sign(owner, "Test landlord")).status==="open", "Landlord alone executed an unclaimed applicant agreement.");
  await role("authenticated", outsider);
  await expectDatabaseError(() => rpc("claim_rental_application_agreement($1)", [agreement]), "AGREEMENT_CLAIM_UNAVAILABLE");
  await db.exec("reset role");
  await db.query("insert into auth.users(id,email) values($1,$2)", [renter, email]);
  await role("authenticated", renter);
  await expectDatabaseError(() => rpc("claim_rental_application_agreement($1)", [agreement]), "AGREEMENT_CLAIM_UNAVAILABLE");
  await db.exec("reset role");
  await db.query("update auth.users set email_confirmed_at=now() where id=$1", [renter]);
  await role("authenticated", renter);
  await expectDatabaseError(() => rpc("get_rental_agreement($1,null)", [agreement]), "AGREEMENT_FORBIDDEN");
  const claimed = await rpc("claim_rental_application_agreement($1)", [agreement]);
  assert(claimed.claimed && !claimed.replayed && (await rpc("claim_rental_application_agreement($1)", [agreement])).replayed,
    "The same verified-email claim did not replay exactly.");
  if (assertDelivery) {
    await expectDatabaseError(() => rpc("get_rental_agreement_invitation_delivery(null,$1)", [agreement]), "AGREEMENT_FORBIDDEN");
    await expectDatabaseError(() => rpc("get_rental_agreement_invitation_delivery($1,$2)", [organizationId, agreement]), "ORGANIZATION_SCOPE_DENIED");
  }
  if (assertTerminalRecovery) {
    const pendingSetup = () => rpc("get_rental_application_signing_setup($1,$2)", [organizationId,application]);
    for (const action of ["declined", "void"]) {
      await db.exec("reset role; begin");
      try {
        if (action === "declined") await role("authenticated", renter);
        else await operator();
        const receipt = await rpc("close_pending_rental_agreement($1,$2,$3)", [agreement,action,action === "void" ? organizationId : null]);
        assert(receipt.agreementId===agreement && receipt.status===action, "The requested agreement did not reach its terminal state.");
        await operator();
        const recovery = await readDelivery();
        const setup = await pendingSetup();
        assert(recovery.reissue?.applicationId===application && recovery.reissue.unitId===unitId && !recovery.resendEligible
          && setup.setupId===prepared.setupId && setup.unitId===unitId && setup.agreementId===null,
        `The exact approved application setup was not recoverable after ${action}.`);
        await role("authenticated", outsider, "aal2");
        await expectDatabaseError(() => readDelivery(), "ORGANIZATION_SCOPE_DENIED");
      } finally {
        await db.exec("rollback; reset role");
      }
    }
  }
  await service();
  const applicantSignature = await sign(renter, "Test applicant");
  if (coLessee) assert(applicantSignature.status==="open", "The agreement executed before the required co-lessee signed.");
  if (jointFirstTime) {
    await expectDatabaseError(() => sign(coLessee,"Other renter"), "AGREEMENT_FORBIDDEN");
    await db.exec("reset role");
    await db.query("insert into auth.users(id,email) values($1,$2)", [coLessee,coLesseeEmail]);
    await role("authenticated",coLessee);
    await expectDatabaseError(() => rpc("claim_rental_application_agreement($1)", [agreement]), "AGREEMENT_CLAIM_UNAVAILABLE");
    await db.exec("reset role");
    await db.query("update auth.users set email_confirmed_at=now() where id=$1", [coLessee]);
    await role("authenticated",coLessee);
    await expectDatabaseError(() => rpc("get_rental_agreement($1,null)", [agreement]), "AGREEMENT_FORBIDDEN");
    assert((await rpc("claim_rental_application_agreement($1)", [agreement])).replayed===false
      && (await rpc("claim_rental_application_agreement($1)", [agreement])).replayed===true,
    "The second verified renter did not independently claim the correct agreement.");
    await service();
    await expectDatabaseError(() => sign(coLessee,"Other renter",false), "AGREEMENT_SIGNATURE_INVALID");
  }
  const executed = coLessee ? await sign(coLessee,"Other renter") : applicantSignature;
  assert(executed.status==="executed" && executed.actorId===(coLessee ?? renter) && executed.sourceVersionId===version && executed.capacity==="lessee",
    "The returned signature receipt did not identify the exact actor or reviewed version.");
  await operator();
  if (assertRecovery) await expectDatabaseError(() => resend(), "AGREEMENT_INVITATION_NOT_OPEN");
  if (jointFirstTime) await expectDatabaseError(() => resendCo(), "AGREEMENT_INVITATION_NOT_OPEN");
  const filed = await rpc("file_executed_rental_agreement($1,$2)", [organizationId, agreement]);
  const next = await getDraft();
  assert(filed.applicationSetupId===prepared.setupId && next.draft.documentVersionId===version && next.revision===draft.revision+1,
    "The exact filed version was not selected automatically in the frozen draft.");
  const activated = await rpc("activate_homeowner_lease_episode($1,$2,$3,$4,true,true)",
    [organizationId, unitId, prepared.setupId, next.revision]);
  if (assertMoveIn) {
    const moveIn = (id = null) => rpc("get_resident_move_in_checklist($1)", [id]);
    await db.exec("reset role; begin");
    try {
      await role("authenticated", renter);
      assert((await moveIn()).items.length===0, "A signer without a resident invitation accessed the resident home projection.");
      const signedChecklist = (await moveIn(agreement)).items;
      assert(signedChecklist.length===1 && signedChecklist[0].tenancyId===activated.tenancyId && signedChecklist[0].startOn===start,
        "The named renter lost their exact upcoming checklist before portal enrollment.");
      await role("authenticated", outsider);
      assert((await moveIn(agreement)).items.length===0, "A different account obtained an executed agreement's move-in.");
      await operator();
      assert((await moveIn(agreement)).items.length===0, "A landlord signer obtained the renter-only checklist.");
      await db.exec("reset role");
      await db.query(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
        select $2,t.organization_id,'resident_person',m.person_id,'active' from public.tenancies t
        join public.household_members m on m.organization_id=t.organization_id and m.household_id=t.household_id
        where t.id=$1 and m.is_financially_responsible`, [activated.tenancyId, renter]);
      await role("authenticated", renter);
      assert((await moveIn()).items[0]?.tenancyId===activated.tenancyId,
        "An enrolled renter lost move-in access ahead of the future household start.");
      await db.exec("reset role");
      await db.query("update public.user_relationships set status='revoked' where user_id=$1 and organization_id=$2", [renter, organizationId]);
      await role("authenticated", renter);
      assert((await moveIn()).items.length===0 && (await moveIn(agreement)).items.length===0,
        "Revocation left a move-in checklist accessible on one of the renter surfaces.");
    } finally {
      await db.exec("rollback; reset role");
    }
    await operator();
  }
  if (assertActivity) {
    const [inquiry, tour] = [randomUUID(), randomUUID()];
    const outsideScope = await rpc("create_homeowner_rental($1,$2::jsonb,$3)", [organizationId, JSON.stringify({
      property: { kind: "new", accountingBookId: null, legalName: "Other Signing Fixture Entity", entityType: "individual",
        name: "Other Property", addressLine1: "54 Fixture Road", addressLine2: "", locality: "Richmond",
        subdivisionCode: "VA", postalCode: "23220", countryCode: "US", timeZone: "America/New_York" },
      space: { name: "Other suite", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private",
        kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
    }), randomUUID()]);
    await db.exec("reset role");
    await db.query(`insert into public.rental_inquiries(id,organization_id,listing_id,property_id,unit_id,
      public_reference,first_name,last_name,email,question,status,verified_at)
      values($1,$2,$3,$4,$5,'INQ-38D398F569A0','Private','Renter',$6,'Sensitive fictional inquiry content.','open',now())`,
    [inquiry, organizationId, listing, propertyId, unitId, email]);
    await db.query(`insert into public.rental_tour_requests(id,organization_id,listing_id,property_id,unit_id,
      public_reference,first_name,last_name,email,property_time_zone,status,verified_at)
      values($1,$2,$3,$4,$5,'TOUR-38D398F569A0','Private','Renter',$6,'America/New_York','requested',now())`,
    [tour, organizationId, listing, propertyId, unitId, email]);
    await db.query(`insert into private.outbox_events(organization_id,event_type,aggregate_type,aggregate_id,correlation_id,payload)
      values($1,'rental_inquiry.verified','rental_inquiry',$2,gen_random_uuid(),jsonb_build_object('privateEmail',$4::text)),
        ($1,'rental_tour.verified','rental_tour',$3,gen_random_uuid(),jsonb_build_object('privateEmail',$4::text)),
        ($1,'rental_application.pending_verification','rental_application',$5,gen_random_uuid(),'{}'),
        ($1,'rental_inquiry.verified','rental_inquiry',gen_random_uuid(),gen_random_uuid(),jsonb_build_object('unitId',$6::uuid))`,
    [organizationId, inquiry, tour, email, application, unitId]);
    await operator();
    const activity = await rpc("get_rental_unit_activity($1,$2)", [organizationId, unitId]);
    assert(activity.unitId===unitId && activity.nextAction.reference==="TOUR-38D398F569A0"
      && activity.events.filter((event) => event.label==="A party signed").length===2
      && activity.events.filter((event) => event.kind==="inquiry").length===1
      && activity.events.some((event) => event.label==="Tenancy recorded")
      && activity.events.some((event) => event.label==="All parties signed" && event.targetId===agreement),
    "Activity missed a verified stage, trusted an unbound event, duplicated signature records, or picked the wrong live action.");
    assert(activity.events.every((event) => Object.keys(event).sort().join(",")==="id,kind,label,occurredAt,reference,targetId")
      && !JSON.stringify(activity).includes(email) && !JSON.stringify(activity).includes("pending_verification")
      && !JSON.stringify(activity).includes("Sensitive fictional inquiry content."),
    "Activity disclosed a private source field.");
    await expectDatabaseError(() => rpc("get_rental_unit_activity($1,$2)", [organizationId, randomUUID()]), "RENTAL_ACTIVITY_UNAVAILABLE");
    await role("authenticated", outsider);
    await expectDatabaseError(() => rpc("get_rental_unit_activity($1,$2)", [organizationId, unitId]), "ORGANIZATION_SCOPE_DENIED");
    await db.exec("reset role");
    const { rows: [membership] } = await db.query(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values($1,$2,'property_manager','active') returning id`, [organizationId, outsider]);
    await db.query("insert into public.membership_property_scopes(organization_id,membership_id,property_id) values($1,$2,$3)",
      [organizationId, membership.id, outsideScope.propertyId]);
    await role("authenticated", outsider);
    await expectDatabaseError(() => rpc("get_rental_unit_activity($1,$2)", [organizationId, unitId]), "RENTAL_ACTIVITY_UNAVAILABLE");
    assert((await rpc("get_rental_unit_activity($1,$2)", [organizationId, outsideScope.unitId])).events.length===0,
      "The scoped property manager did not receive the authorized exact unit.");
    await role("anon");
    await expectDatabaseError(() => rpc("get_rental_unit_activity($1,$2)", [organizationId, unitId]), "permission denied");
  }
  await role("authenticated", renter);
  const bundle = await rpc("get_rental_agreement_artifacts($1,null)", [agreement]);
  const result = await rpc("get_rental_agreement($1,null)", [agreement]);
  const evidence = JSON.parse(bundle.evidenceText);
  assert(result.tenancyStatus==="scheduled" && bundle.source.versionId===version && evidence.approvedTermsSha256,
    "Conversion made the persistent signed receipt inaccessible or lost the approved terms binding.");
  await db.exec("reset role");
  if (jointFirstTime) {
    const roster = await db.query(`select s.email_at_issue
      from private.rental_agreement_signers s where s.agreement_id=$1 and s.capacity='lessee' order by s.email_at_issue`, [agreement]);
    assert(roster.rows.map(row=>row.email_at_issue).join(",")===[email,coLesseeEmail].sort().join(",")
      && evidence.signatures.length===3, "The filed agreement lost one of the separately verified renters.");
  }
  const { rows: [effects] } = await db.query(`select
    (select count(*)::int from private.notification_jobs j where j.idempotency_key=$1) as invites,
    (select count(*)::int from private.outbox_events e where e.event_type='rental_agreement.signed' and e.aggregate_id=$2) as signed,
    (select count(*)::int from public.user_relationships ur where ur.user_id in ($3,$5)) as relationships,
    (select converted_tenancy_id from public.rental_applications a where a.id=$4) as converted`,
  [`rental-agreement-invite:${agreement}:1`, agreement, renter, application, coLessee]);
  assert(effects.invites===1 && effects.signed===(coLessee ? 3 : 2) && effects.relationships===0 && effects.converted===activated.tenancyId,
    "Onboarding granted another relationship, duplicated delivery/signing, or lost the exact tenancy receipt.");
  if (assertNotifications) {
    const { rows } = await db.query(`select template_code,recipient_user_id from private.notification_jobs j
      where j.organization_id=$1 and j.payload->>'agreementId'=$2
        and j.template_code in ('rental_agreement_operator_executed','rental_agreement_renter_executed')`,
    [organizationId, agreement]);
    assert(rows.length===(coLessee ? 3 : 2)
      && rows.some((row) => row.template_code==="rental_agreement_operator_executed" && row.recipient_user_id===owner)
      && rows.some((row) => row.template_code==="rental_agreement_renter_executed" && row.recipient_user_id===renter),
    "Execution must enqueue one exact notice for each signer without leaking the package.");
  }
  return { firstTimeClaim: true, frozenTerms: true, latestPdf: true, namedReceipt: true, persistentExecutedReceipt: true,
    ...(assertActivity && { scopedRentalActivity: true }), ...(assertDelivery && { scopedInvitationDelivery: true }),
    ...(assertRecovery && { exactInvitationResendRecovery: true }),
    ...(assertSourceReview && { exactApplicationSourceReview: true }),
    ...(assertMoveIn && { exactSignerAndResidentMoveIn: true }), ...(coLessee && { namedCoLessee: true }),
    ...(jointFirstTime && { exactIndependentInvitations: true }), ...(preparer && { delegatedPreparation: true }) };
}

export async function proveSelectedApplicationAgreement(db, fixture, { assert, expectDatabaseError, assertListingPaused = false }) {
  const { organizationId, propertyId, unitId, applicationId, applicantId, reviewerId } = fixture;
  const rpc = async (sql, values = []) => (await db.query("select public." + sql + " as result", values)).rows[0].result;
  const role = async (databaseRole, actor, aal = "aal1") => {
    await db.exec("reset role; set role " + databaseRole);
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal',$2,false),set_config('request.jwt.claims','',false)",
      [actor ?? "", aal]);
  };
  await db.exec("reset role");
  const { rows: [application] } = await db.query(`select a.version,a.desired_move_in_on::text as start,
    (a.desired_move_in_on+365)::text as end,l.id as listing_id,l.public_id,l.version as listing_version
    from public.rental_applications a join private.rental_application_evidence_packets p
      on p.application_id=a.id and p.organization_id=a.organization_id
    join public.rental_listings l on l.id=a.listing_id and l.organization_id=a.organization_id
    where a.id=$1 and a.organization_id=$2 and a.unit_id=$3 and p.status='selected' and p.version=p.reviewed_version`,
  [applicationId, organizationId, unitId]);
  assert(application, "Signing proof did not use the same manually selected application and reviewed packet.");
  const [doc, version, agreement] = [randomUUID(), randomUUID(), randomUUID()];
  const digest = createHash("sha256").update("synthetic reviewed lease PDF fixture").digest("hex");
  await db.query(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
    values($1,$2,$3,$4,'rental_agreement_source','Reviewed applicant lease fixture',$5)`,
  [doc, organizationId, propertyId, unitId, reviewerId]);
  await db.query(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,
    mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status)
    values($1,$2,$3,1,'private-documents',$4,'application/pdf',100,$5,'lease.pdf',$6,'clean')`,
  [version, organizationId, doc, `organizations/${organizationId}/unit/${unitId}/${version}/lease.pdf`, digest, reviewerId]);
  await role("authenticated", reviewerId, "aal2");
  const prepared = await rpc("prepare_rental_application_lease($1,$2,$3,$4)",
    [organizationId, applicationId, application.version, randomUUID()]);
  const context = [organizationId, unitId, prepared.setupId];
  const original = await rpc("get_homeowner_lease_episode($1,$2,$3,null,false)", context);
  const terms = { ...original.draft, startDate: application.start, endDate: application.end,
    firstChargeDueDate: application.start, openingBalance: "0", documentVersionId: "", occupancy: "future" };
  const draft = await rpc("save_homeowner_lease_episode($1,$2,$3,$4,$5::jsonb,$6)",
    [...context, original.revision, JSON.stringify(terms), randomUUID()]);
  const sent = await rpc("send_rental_application_agreement($1,$2,$3,$4,$5,$6,$7,10,true,true)",
    [organizationId, applicationId, prepared.setupId, prepared.applicationVersion, draft.revision, agreement, version]);
  assert(sent.agreementId===agreement && sent.status==="open", "Approved evidence did not lead to the exact signing request.");
  const knownEmailClaim = () => rpc("claim_rental_application_agreement($1)", [agreement]);
  await role("authenticated", applicantId);
  assert((await knownEmailClaim()).claimed, "The exact applicant could not access the selected agreement.");
  await role("service_role");
  const sign = (actor, name) => rpc("sign_rental_agreement($1,$2,$3,$4,$5,'esign_consent@1.0.0#260463bcf84a7827',true,true)",
    [actor, agreement, version, digest, name]);
  const signed = await sign(applicantId, "Reviewed Fixture Applicant");
  assert(signed.status==="open" && signed.actorId===applicantId,
    "The applicant's first signature did not leave the landlord's exact counter-signature outstanding.");
  await db.exec("reset role");
  const { rows: countersign } = await db.query(`select recipient_user_id,payload from private.notification_jobs
    where organization_id=$1 and template_code='rental_agreement_signature_required' and payload->>'agreementId'=$2`,
  [organizationId, agreement]);
  assert(countersign.length===1 && countersign[0].recipient_user_id===reviewerId
    && Object.keys(countersign[0].payload).join(",")==="agreementId",
  "Counter-signing did not queue for only the authorized owner or leaked restricted fields.");
  await role("service_role");
  assert((await sign(reviewerId, "Fixture Landlord")).status==="executed", "Landlord counter-signing did not execute the same packet.");
  if (assertListingPaused) {
    assert((await sign(reviewerId, "Fixture Landlord")).replayed, "A replay could repeat lease execution.");
    assert((await rpc("get_public_rental_listing($1)", [application.public_id])) === null,
      "The public share link still accepts leads for a signed rental.");
    await db.exec("reset role");
    const { rows: [listing] } = await db.query(`select l.status,l.version,
      (select count(*)::int from audit.audit_events e where e.resource_id=l.id
        and e.after_data->>'reason'='application_lease_executed') as pauses
      from public.rental_listings l where l.id=$1 and l.organization_id=$2`,
    [application.listing_id, organizationId]);
    assert(listing.status==="paused" && listing.version===application.listing_version+1 && listing.pauses===1,
      "The linked listing was not paused and audited exactly once.");
  }
  await role("authenticated", applicantId);
  const packageResult = await rpc("get_rental_agreement_artifacts($1,null)", [agreement]);
  assert(packageResult.source.versionId===version && JSON.parse(packageResult.evidenceText).signatures.length===2,
    "The exact signed PDF and certificate did not remain visible to the matched applicant.");
  await db.exec("reset role");
  const { rows: [effects] } = await db.query(`select
    (select count(*)::int from private.notification_jobs where organization_id=$1
      and template_code in ('rental_agreement_renter_executed','rental_agreement_operator_executed')
      and payload->>'agreementId'=$2) as completions,
    (select count(*)::int from private.notification_jobs where organization_id=$1
      and template_code='rental_agreement_signing_requested' and payload->>'agreementId'=$2) as invites,
    (select count(*)::int from public.user_relationships where user_id=$3 and organization_id=$1) as relationships`,
  [organizationId, agreement, applicantId]);
  assert(effects.completions===2 && effects.invites===1 && effects.relationships===0,
    "Selected agreement did not retain exact delivery, final notices, and agreement-only authority.");
  await role("authenticated", applicantId);
  await expectDatabaseError(() => rpc("claim_rental_application_agreement($1)", [randomUUID()]), "AGREEMENT_CLAIM_UNAVAILABLE");
  return { selectedEvidenceToExecutedAgreement: true, exactCounterSign: true,
    ...(assertListingPaused && { exactListingPaused: true }) };
}
