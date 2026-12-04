import { randomUUID } from "node:crypto";

export async function validateProfessionalListing(db, { assert, expectDatabaseError, organizationId, propertyId, actor, outsider }) {
  const [staff, backup, photo, photoVersion] = Array.from({ length: 4 }, () => randomUUID());
  const rpc = async (sql, args = []) => (await db.query("select public." + sql + " as result", args)).rows[0].result;
  const operator = async (user = actor) => {
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal','aal2',false),set_config('request.jwt.claims','',false)", [user]);
  };
  const service = () => db.exec("reset role; set role service_role");
  await db.exec("reset role");
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'professional-listing-staff@example.com',now()),($2,'professional-listing-backup@example.com',now())", [staff, backup]);
  await db.query("insert into public.profiles(user_id) values($1),($2) on conflict do nothing", [staff, backup]);
  const membership = (await db.query("insert into public.organization_memberships(organization_id,user_id,role_code,status) values($1,$2,'property_manager','active') returning id", [organizationId,staff])).rows[0].id;
  await db.query("insert into public.membership_property_scopes(organization_id,membership_id,property_id) values($1,$2,$3)", [organizationId,membership,propertyId]);
  await db.query("insert into public.organization_memberships(organization_id,user_id,role_code,status) values($1,$2,'org_owner','active')", [organizationId,backup]);
  await operator();
  const { unitId } = await rpc("create_unit($1,$2,null,'Professional leasing fixture','Apartment',1,1,700,$3)", [organizationId,propertyId,randomUUID()]);
  const authority = () => rpc("get_professional_rental_unit_access($1,$2)", [organizationId,unitId]);
  assert((await authority()).canManageListing, "The professional owner could not open the exact unit for leasing.");
  await db.exec("reset role");
  const { today, moveInOn, tourOn } = (await db.query(`select local::text as "today",(local+4)::text as "moveInOn",(local+10)::text as "tourOn"
    from (select (now() at time zone 'America/New_York')::date local) as rental_clock`)).rows[0];
  // Seed scanner-clean photo metadata to test public authorization and exact attachment.
  await db.query("insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by) values($1,$2,$3,$4,'rental_listing_photo','Professional photo',$5)", [photo,organizationId,propertyId,unitId,actor]);
  await db.query("insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status) values($1,$2,$3,1,'private-documents',$4,'image/jpeg',100,$5,'photo.jpg',$6,'clean')", [photoVersion,organizationId,photo,`organizations/${organizationId}/unit/${unitId}/${photoVersion}/photo.jpg`,"b".repeat(64),actor]);
  const details = { title:"Professional leasing fixture", summary:"A verified scope rental advertising fixture.", rentAmountMinor:135000, availableOn:today,
    visibility:"unlisted", photos:[{ documentVersionId:photoVersion, altText:"Fixture photograph" }] };
  const save = (input = details) => rpc("save_rental_listing($1,$2,0,$3::jsonb,$4)", [organizationId,unitId,JSON.stringify(input),randomUUID()]);
  await operator(staff);
  assert((await authority()).canManageListing === false, "Scoped staff could administer publication.");
  await expectDatabaseError(() => save(), "RENTAL_LISTING_AUTHORITY_REQUIRED");
  await operator(outsider);
  await expectDatabaseError(() => authority(), "ORGANIZATION_SCOPE_DENIED");
  await operator();
  const draft = await save();
  const publish = () => rpc("set_rental_listing_status($1,$2,$3,'published',$4)", [organizationId,draft.listingId,draft.version,randomUUID()]);
  await operator(staff);
  await expectDatabaseError(() => publish(), "RENTAL_LISTING_AUTHORITY_REQUIRED");
  await operator();
  const published = await publish();
  const discover = () => rpc("set_rental_listing_visibility($1,$2,$3,'discoverable',$4)", [organizationId,draft.listingId,published.version,randomUUID()]);
  await service();
  const getListing = () => rpc("get_public_rental_listing($1)", [draft.publicId]);
  const sharing = await getListing();
  assert(sharing.visibility === "unlisted" && sharing.canApply === false && sharing.photos.length === 1,
    "Shareable professional listing disclosed unsupported actions or lost its media.");
  await expectDatabaseError(() => rpc("submit_public_rental_application($1,'Synthetic','Applicant','professional-applicant@example.com',$2,'12 months','', $3,'en-US',$4)",
    [draft.publicId,moveInOn,"a".repeat(64),randomUUID()]), "LISTING_NOT_AVAILABLE");
  await operator();
  assert((await discover()).visibility === "discoverable", "Owner could not opt in to discovery for the published listing.");
  await service();
  assert((await getListing()).visibility === "discoverable", "Discovery did not preserve public detail and media access.");

  const inquiryOperation = randomUUID();
  const inquirer = "professional-inquiry@example.com";
  await rpc("submit_public_rental_inquiry($1,'Synthetic','Prospect',$2,'Is there a bike room?',$3,'en-US',$4)", [draft.publicId,inquirer,"a".repeat(64),inquiryOperation]);
  const inquiryEmail = await rpc("locate_rental_fast_mail('inquiry',$1,$2,$3)", [draft.publicId,inquirer,inquiryOperation]);
  assert(inquiryEmail, "The professional inquiry verification job was unavailable.");
  const inquiryVerification = (await rpc("claim_rental_fast_notification_job($1,'professional-verify-inquiry')", [inquiryEmail]))?.jobs[0];
  assert(inquiryVerification && (await rpc("verify_public_rental_inquiry($1)", [inquiryVerification.payload.verificationToken])).verified, "Professional inquiry did not verify.");
  await db.exec("reset role");
  const inquiry = (await db.query(`select i.id,j.id as job_id,j.recipient_user_id from public.rental_inquiries i
    join private.notification_jobs j on j.organization_id=i.organization_id and j.payload->>'inquiryReference'=i.public_reference
    where i.organization_id=$1 and i.unit_id=$2 and j.template_code='message_rental_inquiry_received'`, [organizationId,unitId])).rows[0];
  assert(inquiry?.recipient_user_id === actor, "Professional inquiry was not routed to its active listing owner.");
  await operator(staff);
  const thread = await rpc("manage_rental_conversation($1,'inquiry',$2,'The fixture has a bike room.',$3)", [organizationId,inquiry.id,randomUUID()]);
  assert(thread.messages.length === 1, "Scoped professional staff could not respond to the verified inquiry.");
  await db.exec("reset role");
  await db.query("update public.profiles set status='locked' where user_id=$1", [actor]);
  const stale = (await db.query("select private.claim_notification_job_batch('email',1,'professional-stale-owner',$1,true) as result",
    [inquiry.job_id])).rows[0].result;
  const canceled = (await db.query("select status,last_error from private.notification_jobs where id=$1", [inquiry.job_id])).rows[0];
  assert(stale.jobs.length === 0 && canceled.status === "canceled" && canceled.last_error === "RECIPIENT_SCOPE_ENDED",
    "The worker exposed a pending prospect notification to a locked account.");

  await service();
  await rpc("submit_public_rental_tour_request($1,'Synthetic','Tourist','professional-tour@example.com',$2::jsonb,$3,'en-US',$4)",
    [draft.publicId,JSON.stringify([`${tourOn}T10:00`]),"c".repeat(64),randomUUID()]);
  await db.exec("reset role");
  const tour = (await db.query(`select t.id,j.payload->>'verificationToken' as token
    from public.rental_tour_requests t join private.rental_tour_verifications v on v.tour_request_id=t.id
    join private.notification_jobs j on j.id=v.notification_job_id where t.organization_id=$1 and t.unit_id=$2`, [organizationId,unitId])).rows[0];
  await service();
  assert(tour && (await rpc("verify_public_rental_tour($1)", [tour.token])).verified, "Professional tour did not verify.");
  await db.exec("reset role");
  const tourMail = (await db.query(`select j.recipient_user_id from private.notification_jobs j where j.organization_id=$1
    and j.template_code='message_rental_tour_received' and j.payload->>'unitId'=$2`, [organizationId,unitId])).rows[0];
  assert(tourMail?.recipient_user_id === backup, "A verified professional tour did not fall back to the next eligible owner.");
  await db.query("update public.profiles set status='active' where user_id=$1", [actor]);
  await operator(staff);
  const inbox = await db.query("select id from public.rental_tour_requests where organization_id=$1 and unit_id=$2", [organizationId,unitId]);
  assert(inbox.rows.some(row => row.id === tour.id), "Scoped professional staff could not load verified tours.");
  return { professionalOwnerPublication:true, scopedStaffInbox:true, verifiedInquiryAndTour:true, liveOwnerFallback:true,
    staleRecipientCanceled:true, professionalApplicationBlocked:true, publicCleanMedia:true, explicitDiscovery:true };
}
