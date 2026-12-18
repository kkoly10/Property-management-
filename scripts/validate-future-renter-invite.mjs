import { randomBytes, randomUUID } from "node:crypto";

/**
 * 20261219040000: a renter on a signed lease that starts later can be invited before move-in.
 * Builds a homeowner rental with a scheduled (future) tenancy, then proves the landlord can invite
 * its renter, an operator without that property cannot, the renter can accept, and a member whose
 * membership would only begin after move-in is still refused.
 */
export async function validateFutureRenterInvite(db, { assert, expectDatabaseError, createOrganizationAsServer }) {
  const actor = randomUUID(), outsider = randomUUID(), renter = randomUUID(), lateRenter = randomUUID();
  const email = "future-invite-renter@example.com", lateEmail = "future-invite-late@example.com";
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now()),($3,$4,now()),($5,$6,now()),($7,$8,now())",
    [actor, "future-invite-owner@example.com", outsider, "future-invite-outsider@example.com", renter, email, lateRenter, lateEmail]);
  const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
  const org = (await createOrganizationAsServer(db, actor, `'Future Invite Homeowner','future-invite-homeowner','self_managing','US','en-US','America/New_York','${binding}','future-invite-org'`)).rows[0].result.organizationId;
  await createOrganizationAsServer(db, outsider, `'Future Invite Other','future-invite-other','self_managing','US','en-US','America/New_York','${binding}','future-invite-other-org'`);
  const act = async (id = actor) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${id}'`);
  const rpc = async (name, args, values) => (await db.query(`select public.${name}(${args}) as r`, values)).rows[0].r;

  await act();
  const rental = await rpc("create_homeowner_rental", "$1,$2::jsonb,$3", [org, JSON.stringify({
    property: { kind: "new", accountingBookId: null, legalName: "Future Invite Owner", entityType: "individual", name: "Future invite home",
      addressLine1: "200 Example Road", addressLine2: "", locality: "Example", subdivisionCode: "MD", postalCode: "20901", countryCode: "US", timeZone: "America/New_York" },
    space: { name: "Basement", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private", kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
  }), randomUUID()]);
  const grant = await rpc("create_document_upload_grant", "$1,'unit',$2,'signed_lease',$3,$4,'application/pdf',2048,$5",
    [org, rental.unitId, "future-invite-lease", "future-invite-lease.pdf", randomUUID()]);
  const checksum = "c".repeat(64);
  await db.exec("reset role; set role service_role");
  const finalized = await rpc("finalize_document", "$1,$2,$3,$4", [actor, grant.grantId, checksum, randomUUID()]);
  const jobs = await rpc("claim_document_scan_jobs", "100,$1", ["future-invite-scan"]);
  const job = jobs.jobs.find((j) => j.documentVersionId === finalized.versionId);
  await rpc("complete_document_scan_attempt", "$1,$2,'clean',$3,'local-fixture-scanner',$4", [job.documentScanJobId, "future-invite-scan", checksum, "future-invite-clean"]);

  await act();
  const startDate = (await db.query("select ((now() at time zone 'America/New_York')::date+14)::text as d")).rows[0].d;
  const draft = { householdName: "Future household", occupancy: "future", startDate, endDate: "", rentAmount: "1450.00", rentFrequency: "monthly",
    openingBalance: "0", firstChargeDueDate: startDate, documentVersionId: finalized.versionId, upload: null,
    members: [
      { firstName: "Jamie", lastName: "Future", email, phoneE164: "", primaryContact: true, financiallyResponsible: true },
      { firstName: "Late", lastName: "Joiner", email: lateEmail, phoneE164: "", primaryContact: false, financiallyResponsible: false },
    ] };
  const setupId = randomUUID();
  const saved = await rpc("save_homeowner_lease_episode", "$1,$2,null,0,$3::jsonb,$4", [org, rental.unitId, JSON.stringify(draft), setupId]);
  const activated = await rpc("activate_homeowner_lease_episode", "$1,$2,$3,$4,true,true", [org, rental.unitId, setupId, saved.revision]);
  await db.exec("reset role");
  const tenancy = (await db.query("select status, possession_start::text as possession from public.tenancies where id=$1", [activated.tenancyId])).rows[0];
  assert(tenancy.status === "scheduled" && tenancy.possession === startDate, "Fixture tenancy is not a future scheduled lease.");
  const personFor = (address) => activated.people.find((p) => p.email === address).personId;
  const person = personFor(email), latePerson = personFor(lateEmail);
  const memberships = (await db.query("select person_id, starts_on::text as starts from public.household_members where organization_id=$1", [org])).rows;
  assert(memberships.length === 2 && memberships.every((m) => m.starts > (new Date().toISOString().slice(0, 10))),
    "Fixture memberships do not begin in the future.");
  // A second member whose membership only begins after move-in stays outside the invite rule.
  const after = (await db.query("select ($1::date+7)::text as d", [startDate])).rows[0].d;
  await db.query("update public.household_members set starts_on=$1 where organization_id=$2 and person_id=$3", [after, org, latePerson]);

  const invite = (as, who, address, token, key) => act(as).then(() => rpc("invite_relationship_user",
    "$1,$2,'resident_person',$3,$4,'en-US','crecy_living',$5,$6,$7", [org, who === person ? renter : lateRenter, who, address, token, token.slice(0, 10), key]));
  const hex = () => randomBytes(32).toString("hex");
  const token = hex();
  const invitation = await invite(actor, person, email, token, "future-invite-renter-0001");
  assert(typeof invitation.invitationId === "string", "Renter of a scheduled lease could not be invited before move-in.");
  const replay = await invite(actor, person, email, token, "future-invite-renter-0001");
  assert(replay.invitationId === invitation.invitationId, "Future renter invite replay duplicated the invitation.");
  await expectDatabaseError(() => invite(outsider, person, email, hex(), "future-invite-outsider-0001"), "PROPERTY_SCOPE_DENIED");
  await expectDatabaseError(() => invite(actor, latePerson, lateEmail, hex(), "future-invite-late-0001"), "PROPERTY_SCOPE_DENIED");

  await act(renter);
  await rpc("accept_relationship_invitation", "$1", [token]);
  await db.exec("reset role");
  const relationship = (await db.query("select status from public.user_relationships where organization_id=$1 and user_id=$2 and relationship_id=$3",
    [org, renter, person])).rows[0];
  assert(relationship?.status === "active", "Future renter could not accept the invitation.");
  return { scheduledRenterInvited: true, replaySafe: true, outsiderDenied: true, postMoveInMemberDenied: true, accepted: true };
}
