import { createHash, randomUUID } from "node:crypto";

/**
 * 20261219060000: a standalone rental agreement can name a renter who has no Crecy account yet.
 *
 * The landlord names three renters: one with a verified account (signs as before), one with no account and one
 * with an unconfirmed sign-up. The two without a verified account get a claim slot and a private invitation link.
 * The agreement cannot execute until every slot is claimed and signed; only the invited address can claim; the
 * owner sees each invitation and can resend it; voiding the agreement cancels unsent invitations and tells the
 * invited renters it closed.
 */
export async function validateStandaloneFirstTimeRenters(db, { assert, expectDatabaseError }) {
  const disclosure = "esign_consent@1.0.0#260463bcf84a7827";
  const [owner, existing, unconfirmed, outsider, documentId, versionId, agreementId] = Array.from({ length: 7 }, () => randomUUID());
  const email = (name) => `${name}@first-time-agreement.example`;
  const newcomerEmail = email("newcomer");
  const sha = (value) => createHash("sha256").update(value).digest("hex");
  const sourceHash = "c".repeat(64);
  const rpc = async (sql, values = []) => (await db.query("select public." + sql + " as result", values)).rows[0].result;
  const auth = async (id, level = "aal1") => {
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal',$2,false),set_config('request.jwt.claims','',false)", [id, level]);
  };
  const service = () => db.exec("reset role; set role service_role");
  const superuser = () => db.exec("reset role");

  await superuser();
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now()),($3,$4,now()),($5,$6,null),($7,$8,now())",
    [owner, email("owner"), existing, email("existing"), unconfirmed, email("unconfirmed"), outsider, email("outsider")]);
  await service();
  const { organizationId } = await rpc(
    "create_organization_as_actor($1,'First-time Renter Fixture','first-time-renters','self_managing','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',$2)",
    [owner, randomUUID()],
  );
  await auth(owner, "aal2");
  const rental = await rpc("create_homeowner_rental($1,$2::jsonb,$3)", [organizationId, JSON.stringify({
    property: { kind: "new", accountingBookId: null, legalName: "Fixture Landlord", entityType: "individual",
      name: "Cedar House", addressLine1: "4 Cedar Lane", addressLine2: "", locality: "Richmond",
      subdivisionCode: "VA", postalCode: "23220", countryCode: "US", timeZone: "America/New_York" },
    space: { name: "Garden suite", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private",
      kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
  }), randomUUID()]);
  await superuser();
  await db.query("insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,source,status,operator_supplied_unverified,created_by) values($1,$2,$3,$4,'rental_agreement_source','Garden suite lease','operator_supplied','active',true,$5)",
    [documentId, organizationId, rental.propertyId, rental.unitId, owner]);
  await db.query("insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status) values($1,$2,$3,1,'private-documents',$4,'application/pdf',2048,$5,'lease.pdf',$6,'clean')",
    [versionId, organizationId, documentId, "organizations/" + organizationId + "/unit/" + rental.unitId + "/" + versionId + "/lease.pdf", sourceHash, owner]);

  const named = [email("existing"), newcomerEmail, email("unconfirmed")];
  const issue = (id = agreementId, emails = named) =>
    rpc("issue_rental_agreement($1,$2,$3,$4,$5,14,true)", [organizationId, id, rental.unitId, versionId, emails]);
  const sign = (id, actor, name) => rpc("sign_rental_agreement($1,$2,$3,$4,$5,$6,true,true)", [actor, id, versionId, sourceHash, name, disclosure]);
  const claim = (id = agreementId) => rpc("claim_rental_application_agreement($1)", [id]);
  const begin = (token, requestEmail = false) => rpc("begin_rental_application_signer_access($1,$2)", [sha(token), requestEmail]);
  const slots = async (id = agreementId) => (await superuser(), (await db.query(`select c.id,c.expected_email,c.token_hash,c.is_primary,c.claimed_by,
      j.id as job_id,j.status as job_status,j.recipient_address,j.payload,j.last_error
    from private.rental_agreement_signer_claims c join private.notification_jobs j on j.id=c.notification_job_id
    where c.agreement_id=$1 order by c.expected_email`, [id])).rows);

  // ---- Issue to a verified account, a newcomer and an unconfirmed sign-up -----------------------------------------
  await auth(owner, "aal2");
  await expectDatabaseError(() => issue(randomUUID(), [email("owner"), newcomerEmail]), "INVALID_AGREEMENT_PARTIES");
  const issued = await issue();
  assert(issued.status === "open" && issued.invitedCount === 2, `Issuing to two renters without accounts returned ${JSON.stringify(issued)}.`);
  const replay = await issue(agreementId, [...named].reverse());
  assert(replay.replayed === true, "Reissuing the same agreement did not replay.");
  const opened = await slots();
  assert(opened.length === 2 && opened.map((slot) => slot.expected_email).join() === [newcomerEmail, email("unconfirmed")].join()
    && opened.every((slot) => !slot.is_primary && slot.claimed_by === null && slot.job_status === "queued"
      && slot.recipient_address === slot.expected_email && slot.payload.agreementId === agreementId
      && sha(slot.payload.signingInvitationToken) === slot.token_hash),
  `The two renters without accounts did not each get one private invitation: ${JSON.stringify(opened.map((slot) => ({ ...slot, payload: undefined })))}.`);
  assert(JSON.stringify([...issued.invitationJobIds].sort()) === JSON.stringify(opened.map((slot) => slot.job_id).sort()),
    "The issue response did not name exactly the two invitation emails to send now.");
  const tokens = Object.fromEntries(opened.map((slot) => [slot.expected_email, slot.payload.signingInvitationToken]));
  const people = (await db.query(`select s.capacity,s.user_id from private.rental_agreement_signers s where s.agreement_id=$1 order by s.capacity`, [agreementId])).rows;
  assert(people.length === 2 && people.some((row) => row.capacity === "landlord" && row.user_id === owner)
    && people.some((row) => row.capacity === "lessee" && row.user_id === existing),
  "Only the landlord and the renter with a verified account should be signers before anyone claims an invitation.");
  const coLessee = (await db.query(`select recipient_user_id from private.notification_jobs
    where template_code='rental_agreement_co_lessee_requested' and payload->>'agreementId'=$1`, [agreementId])).rows;
  assert(coLessee.length === 1 && coLessee[0].recipient_user_id === existing,
    "The renter with an account should get the sign-in email; invited renters get only their invitation.");
  await auth(owner, "aal2");
  const listed = (await rpc("list_rental_agreements($1)", [organizationId])).find((row) => row.agreementId === agreementId);
  assert(listed?.requiredCount === 4 && listed.signedCount === 0, `The agreement should need four signatures, not ${listed?.requiredCount}.`);

  // ---- The owner sees and can resend each invitation ---------------------------------------------------------------
  const delivery = await rpc("get_rental_agreement_invitation_delivery($1,$2)", [organizationId, agreementId]);
  assert(delivery.state === null && delivery.additional?.length === 2 && delivery.additional.every((slot) => slot.state === "queued" && slot.resendEligible),
    `The owner did not see both invitations: ${JSON.stringify(delivery)}.`);
  const newcomerSlot = opened.find((slot) => slot.expected_email === newcomerEmail);
  const resend = (operation = randomUUID()) => rpc("resend_rental_agreement_signer_invitation($1,$2,$3,$4)", [organizationId, agreementId, operation, newcomerSlot.id]);
  await expectDatabaseError(() => resend(), "AGREEMENT_INVITATION_RESEND_COOLDOWN");
  await superuser();
  await db.query("update private.notification_jobs set created_at=created_at-interval '10 minutes' where id=$1", [newcomerSlot.job_id]);
  await auth(owner);
  await expectDatabaseError(() => resend(), "MFA_REQUIRED");
  await auth(outsider, "aal2");
  await expectDatabaseError(() => resend(), "ORGANIZATION_SCOPE_DENIED");
  await auth(owner, "aal2");
  const operation = randomUUID();
  const resent = await resend(operation);
  assert(resent.replayed === false && resent.slotId === newcomerSlot.id && (await resend(operation)).replayed === true,
    "Resending a standalone invitation did not create exactly one new email.");
  const [afterResend] = (await slots()).filter((slot) => slot.expected_email === newcomerEmail);
  const previousJob = (await db.query("select status,payload from private.notification_jobs where id=$1", [newcomerSlot.job_id])).rows[0];
  assert(afterResend.job_id === resent.notificationJobId && afterResend.token_hash !== newcomerSlot.token_hash
    && previousJob.status === "canceled" && !("signingInvitationToken" in previousJob.payload),
  "The resend did not replace the link and retire the old one.");
  await service();
  assert(await begin(tokens[newcomerEmail]) === null, "The replaced invitation link still opens the agreement.");
  tokens[newcomerEmail] = afterResend.payload.signingInvitationToken;

  // ---- Opening the link and claiming the place ----------------------------------------------------------------------
  await service();
  assert(await begin("f".repeat(64)) === null, "An unknown link opened an agreement.");
  const access = await begin(tokens[newcomerEmail], true);
  assert(access.agreementId === agreementId && access.expectedEmail === newcomerEmail && access.throttled === false,
    "The invitation link did not name the agreement and the invited address.");
  assert((await begin(tokens[newcomerEmail], true)).throttled === true, "Repeated sign-in emails for one link were not throttled.");

  // The claim route creates the newcomer's account and verifies the address before claiming.
  const newcomer = randomUUID();
  await superuser();
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now())", [newcomer, newcomerEmail]);
  await auth(outsider);
  await expectDatabaseError(() => claim(), "AGREEMENT_CLAIM_UNAVAILABLE");
  await auth(owner);
  await expectDatabaseError(() => claim(), "AGREEMENT_CLAIM_UNAVAILABLE");
  await auth(unconfirmed);
  await expectDatabaseError(() => claim(), "AGREEMENT_CLAIM_UNAVAILABLE");
  await auth(newcomer);
  const claimed = await claim();
  assert(claimed.claimed === true && claimed.replayed === false && (await claim()).replayed === true, "The newcomer could not claim their place exactly once.");
  const view = await rpc("get_rental_agreement($1,null)", [agreementId]);
  assert(view.myCapacity === "lessee" && view.requiredCount === 4, "The newcomer cannot see the agreement as a renter after claiming.");

  // ---- Nobody's signatures execute it while an invitation is unclaimed ------------------------------------------
  await service();
  assert((await sign(agreementId, existing, "Existing Renter")).status === "open", "One renter's signature executed the agreement.");
  assert((await sign(agreementId, newcomer, "New Renter")).status === "open", "Two renters' signatures executed the agreement.");
  assert((await sign(agreementId, owner, "Fixture Landlord")).status === "open",
    "The agreement executed while an invited renter had not yet claimed their place.");
  await superuser();
  await db.query("update auth.users set email_confirmed_at=now() where id=$1", [unconfirmed]);
  await auth(unconfirmed);
  assert((await claim()).claimed === true, "The renter who confirmed their sign-up could not claim their place.");
  await service();
  assert((await sign(agreementId, unconfirmed, "Third Renter")).status === "executed", "The last invited renter's signature did not execute the agreement.");
  await superuser();
  const trace = (await db.query(`select
      (select count(*)::int from audit.audit_events where resource_id=$1 and action_code='rental_agreement.signer_access_claimed') as claims,
      (select count(*)::int from private.rental_agreement_signatures where agreement_id=$1) as signatures,
      (select count(*)::int from private.rental_agreement_signer_claims where agreement_id=$1 and claimed_by is null) as open_slots`, [agreementId])).rows[0];
  assert(trace.claims === 2 && trace.signatures === 4 && trace.open_slots === 0, `Claims or signatures were not all recorded: ${JSON.stringify(trace)}.`);
  await service();
  const afterExecution = await begin(tokens[email("unconfirmed")]);
  assert(afterExecution?.agreementId === agreementId, "A claimed renter's link should still open the executed agreement.");

  // ---- Voiding an agreement cancels unsent invitations and tells the invited renter ------------------------------
  const voided = randomUUID();
  const lateEmail = email("late");
  await auth(owner, "aal2");
  await issue(voided, [lateEmail]);
  const [lateSlot] = await slots(voided);
  await auth(owner, "aal2");
  assert((await rpc("close_pending_rental_agreement($1,'void',$2)", [voided, organizationId])).status === "void", "The owner could not void the invitation-only agreement.");
  const [closedSlot] = await slots(voided);
  const closedMail = (await db.query(`select count(*)::int as n from private.notification_jobs
    where template_code='rental_agreement_renter_closed' and recipient_address=$1`, [lateEmail])).rows[0].n;
  assert(closedSlot.job_status === "canceled" && closedSlot.last_error === "AGREEMENT_ENDED" && closedMail === 1,
    "Voiding did not cancel the unsent invitation and tell the invited renter the agreement closed.");
  await service();
  assert(await begin(lateSlot.payload.signingInvitationToken) === null, "A voided agreement's invitation link still opens it.");

  return { invitedWithoutAccounts: 2, claimedAfterSignUp: 2, executionWaitedForSlots: true, ownerResend: true, voidedInvitationClosed: true };
}
