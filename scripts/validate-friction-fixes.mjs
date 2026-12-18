import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

/**
 * 20261219050000: friction found in the end-to-end runs.
 *
 * On a homeowner rental whose lease starts in two weeks:
 *  - the renter who accepts before move-in can message the landlord at once, and both sides see the
 *    landlord's name rather than "Property management"; the backfill opens the conversation for a
 *    renter who accepted before this migration;
 *  - a check recorded before any charge is due is held as the renter's credit (2010), a check for more
 *    than is open applies part and holds the rest, the credit is applied with the same command as online
 *    credit, and a reversal takes back exactly what was applied and what was still held.
 */
export async function validateFrictionFixes(db, { assert, expectDatabaseError, createOrganizationAsServer }) {
  const landlord = randomUUID(), renter = randomUUID();
  const email = "friction-renter@example.com";
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,now()),($3,$4,now())",
    [landlord, "friction-landlord@example.com", renter, email]);
  const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
  const org = (await createOrganizationAsServer(db, landlord, `'Rivera Rentals','friction-homeowner','self_managing','US','en-US','America/New_York','${binding}','friction-org'`)).rows[0].result.organizationId;
  const act = async (id = landlord) => db.exec(`reset role; set role authenticated; set request.jwt.claim.sub='${id}'; set request.jwt.claim.aal='aal2'`);
  const rpc = async (name, args, values = []) => (await db.query(`select public.${name}(${args}) as r`, values)).rows[0].r;
  const superuser = () => db.exec("reset role");

  // A clean, scanned document, uploaded the way the browser does and scanned the way the worker does.
  const cleanDocument = async (parentType, parentId, documentType, title, filename, mime, tag) => {
    await act();
    const grant = await rpc("create_document_upload_grant", "$1,$2,$3,$4,$5,$6,$7,2048,$8",
      [org, parentType, parentId, documentType, title, filename, mime, `friction-grant-${tag}`]);
    const checksum = randomBytes(32).toString("hex");
    await db.exec("reset role; set role service_role");
    const finalized = await rpc("finalize_document", "$1,$2,$3,$4", [landlord, grant.grantId, checksum, `friction-finalize-${tag}`]);
    const jobs = await rpc("claim_document_scan_jobs", "100,$1", [`friction-scan-${tag}`]);
    const job = jobs.jobs.find((j) => j.documentVersionId === finalized.versionId);
    await rpc("complete_document_scan_attempt", "$1,$2,'clean',$3,'local-fixture-scanner',$4",
      [job.documentScanJobId, `friction-scan-${tag}`, checksum, `friction-clean-${tag}`]);
    await superuser();
    return finalized;
  };

  await act();
  const rental = await rpc("create_homeowner_rental", "$1,$2::jsonb,$3", [org, JSON.stringify({
    property: { kind: "new", accountingBookId: null, legalName: "Pat Rivera", entityType: "individual", name: "Maple Avenue house",
      addressLine1: "12 Maple Avenue", addressLine2: "", locality: "Example", subdivisionCode: "MD", postalCode: "20901", countryCode: "US", timeZone: "America/New_York" },
    space: { name: "Maple Avenue house", type: "entire_home", bedrooms: 3, bathrooms: 2, entrance: "private", kitchen: "private", bathroom: "private", laundry: "private", utilitiesNotes: "", parkingNotes: "" },
  }), randomUUID()]);
  await superuser();
  const propertyId = (await db.query("select property_id from public.units where id=$1", [rental.unitId])).rows[0].property_id;
  const orgName = (await db.query("select display_name from public.organizations where id=$1", [org])).rows[0].display_name;
  const lease = await cleanDocument("unit", rental.unitId, "signed_lease", "friction-lease", "friction-lease.pdf", "application/pdf", "lease");

  await act();
  const startDate = (await db.query("select ((now() at time zone 'America/New_York')::date+14)::text as d")).rows[0].d;
  const draft = { householdName: "Lee household", occupancy: "future", startDate, endDate: "", rentAmount: "350.00", rentFrequency: "monthly",
    openingBalance: "0", firstChargeDueDate: startDate, documentVersionId: lease.versionId, upload: null,
    members: [{ firstName: "Jamie", lastName: "Lee", email, phoneE164: "", primaryContact: true, financiallyResponsible: true }] };
  const setupId = randomUUID();
  const saved = await rpc("save_homeowner_lease_episode", "$1,$2,null,0,$3::jsonb,$4", [org, rental.unitId, JSON.stringify(draft), setupId]);
  const activated = await rpc("activate_homeowner_lease_episode", "$1,$2,$3,$4,true,true", [org, rental.unitId, setupId, saved.revision]);
  const tenancyId = activated.tenancyId;
  const person = activated.people.find((p) => p.email === email).personId;
  await superuser();
  assert((await db.query("select status from public.tenancies where id=$1", [tenancyId])).rows[0].status === "scheduled",
    "Fixture: the lease is not a future scheduled tenancy.");

  // ---- 1. Messaging before move-in, under the landlord's name ---------------------------------------------
  await act();
  const token = randomBytes(32).toString("hex");
  await rpc("invite_relationship_user", "$1,$2,'resident_person',$3,$4,'en-US','crecy_living',$5,$6,$7",
    [org, renter, person, email, token, token.slice(0, 10), "friction-invite-0001"]);
  await act(renter);
  await rpc("accept_relationship_invitation", "$1", [token]);
  await superuser();
  const conversationFor = async () => (await db.query(`select c.id, cp.left_at from public.conversations c
    join public.conversation_participants cp on cp.conversation_id=c.id and cp.user_id=$2
    where c.organization_id=$1 and c.tenancy_id=$3 and c.conversation_type='operator_resident'`, [org, renter, tenancyId])).rows;
  const opened = await conversationFor();
  assert(opened.length === 1 && opened[0].left_at === null,
    "A renter who accepted before move-in was not given a conversation with the landlord.");

  // The backfill opens it for a renter who accepted before this change.
  await db.exec("set session_replication_role = replica");
  await db.query("delete from public.conversation_participants where conversation_id=$1", [opened[0].id]);
  await db.query("delete from public.conversations where id=$1", [opened[0].id]);
  await db.exec("set session_replication_role = origin");
  assert((await conversationFor()).length === 0, "Fixture: the conversation was not removed before the backfill.");
  const migration = await readFile(new URL("../supabase/migrations/20261219050000_friction_fixes.sql", import.meta.url), "utf8");
  const backfill = migration.slice(migration.indexOf("-- Renters who accepted an invitation before move-in"), migration.indexOf("-- 2. Manual payments"));
  assert(backfill.includes("insert into public.conversation_participants"), "Fixture: the backfill block was not found in the migration.");
  await db.exec(backfill);
  const reopened = await conversationFor();
  assert(reopened.length === 1 && reopened[0].left_at === null, "The backfill did not open the pre-move-in renter's conversation.");
  await db.exec(backfill);
  assert((await conversationFor()).length === 1, "Running the backfill twice duplicated the conversation.");
  const conversationId = reopened[0].id;

  await act();
  await rpc("send_conversation_message", "$1,$2,$3", [conversationId, "Welcome! Keys are ready on move-in day.", "friction-message-0001"]);
  await act(renter);
  const inbox = await rpc("get_relationship_conversation_workspace", "");
  const listed = inbox.items.find((item) => item.conversationId === conversationId);
  assert(listed?.audienceLabel === orgName, `The renter's inbox named the landlord "${listed?.audienceLabel}", not "${orgName}".`);
  const thread = await rpc("get_conversation_detail", "$1", [conversationId]);
  assert(thread.audienceLabel === orgName && thread.messages.length === 1 && thread.messages[0].senderLabel === orgName,
    `The renter saw the landlord's message from "${thread.messages[0]?.senderLabel}", not "${orgName}".`);
  await rpc("send_conversation_message", "$1,$2,$3", [conversationId, "Thanks! Can I drop boxes off early?", "friction-message-0002"]);
  await act();
  const staffThread = await rpc("get_conversation_detail", "$1", [conversationId]);
  assert(staffThread.messages.length === 2 && staffThread.messages[1].senderLabel === "Resident",
    "The landlord did not receive the renter's reply sent before move-in.");

  // ---- 2. A check recorded before rent is due is held as credit ------------------------------------------
  const evidence = await cleanDocument("property", propertyId, "payment_evidence", "Check 1042", "check-1042.jpg", "image/jpeg", "evidence");
  await act();
  const options = await rpc("get_manual_payment_options", "$1", [org]);
  const option = options.tenancies.find((item) => item.tenancyId === tenancyId);
  assert(option && option.tenancyStatus === "scheduled" && option.propertyId === propertyId,
    "A renter whose lease starts later is not offered for recording a payment, or without its property.");
  assert(option.evidenceDocuments.some((document) => document.documentId === evidence.documentId),
    "The payment evidence uploaded for the property is not offered for the payment.");
  const receivedAt = new Date().toISOString();
  const record = (amount, allocations, reference, key) => rpc("record_manual_payment", "$1,$2,'check',$3,'USD',$4,$5,$6,$7::jsonb,$8,$9",
    [org, tenancyId, amount, receivedAt, "Check received before move-in", evidence.documentId, JSON.stringify(allocations), reference, key]);
  const legs = async (journalId) => (await superuser(), (await db.query(`select a.account_code as code, e.debit_minor::int as debit, e.credit_minor::int as credit
    from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
    where e.journal_transaction_id=$1 order by a.account_code`, [journalId])).rows);
  const unapplied = async (paymentId) => (await superuser(),
    Number((await db.query("select private.payment_unapplied_minor($1,$2) as n", [org, paymentId])).rows[0].n));
  const paymentRow = async (paymentId) => (await superuser(), (await db.query(
    "select status, version, journal_transaction_id, receipt_document_id from public.payments where id=$1", [paymentId])).rows[0]);

  const prepaid = await record(50000, [], "CHK-1042", "friction-pay-0001");
  assert(prepaid.unappliedMinor === 50000, `A prepayment reported ${prepaid.unappliedMinor} held as credit; expected 50000.`);
  const prepaidRow = await paymentRow(prepaid.paymentId);
  const prepaidJournal = (await db.query("select unapplied_payment_id from public.journal_transactions where id=$1", [prepaidRow.journal_transaction_id])).rows[0];
  assert(prepaidRow.status === "succeeded" && prepaidJournal.unapplied_payment_id === prepaid.paymentId,
    "The prepayment journal does not name the payment whose credit it holds.");
  assert(JSON.stringify(await legs(prepaidRow.journal_transaction_id)) === JSON.stringify([
    { code: "1010", debit: 50000, credit: 0 }, { code: "2010", debit: 0, credit: 50000 }]),
  "A prepayment did not post check cash against unapplied credit.");
  assert(await unapplied(prepaid.paymentId) === 50000, "The prepayment's credit is not 50000.");
  await act();
  const replay = await record(50000, [], "CHK-1042", "friction-pay-0001");
  assert(replay.paymentId === prepaid.paymentId, "Replaying the prepayment recorded it twice.");

  // ---- 3. More than is open: apply part, hold the rest ----------------------------------------------------
  await act();
  const charge = await rpc("post_tenancy_charge", "$1,$2,'rent','January rent',35000,$3,$4", [org, tenancyId, startDate, "friction-charge-0001"]);
  const mixed = await record(30000, [{ chargeId: charge.chargeId, amountMinor: 20000 }], "CHK-1043", "friction-pay-0002");
  assert(mixed.unappliedMinor === 10000, `A payment over the allocation held ${mixed.unappliedMinor}; expected 10000.`);
  const mixedRow = await paymentRow(mixed.paymentId);
  assert(JSON.stringify(await legs(mixedRow.journal_transaction_id)) === JSON.stringify([
    { code: "1010", debit: 30000, credit: 0 }, { code: "1100", debit: 0, credit: 20000 }, { code: "2010", debit: 0, credit: 10000 }]),
  "A partly allocated payment did not split between the charge and credit.");
  await act();
  await expectDatabaseError(() => record(10000, [{ chargeId: charge.chargeId, amountMinor: 15000 }], "CHK-1044", "friction-pay-0003"),
    "ALLOCATION_TOTAL_EXCEEDS_PAYMENT");
  await act();
  const detail = await rpc("get_payment_detail", "$1,$2", [org, mixed.paymentId]);
  assert(detail.unappliedMinor === 10000 && detail.unappliedTargets.some((target) => target.chargeId === charge.chargeId && target.availableMinor === 15000),
    "The payment page does not offer a check's credit for the charge still open.");
  await act();
  const mixedReceipt = await rpc("get_payment_receipt", "$1", [mixedRow.receipt_document_id]);
  assert(mixedReceipt.unappliedMinor === 10000 && mixedReceipt.allocations.length === 1,
    "The receipt does not show the part held as credit.");

  // ---- 4. Credit from a check is applied with the online-credit command --------------------------------
  await act();
  const applied = await rpc("transition_unapplied_rent_cash", "$1,$2,$3,'apply',$4::jsonb,null,'Apply the deposit check to January rent',$5",
    [org, prepaid.paymentId, prepaidRow.version, JSON.stringify([{ chargeId: charge.chargeId, amountMinor: 10000 }]), randomUUID()]);
  assert(applied.unappliedMinor === 40000, `Applying credit left ${applied.unappliedMinor}; expected 40000.`);
  await superuser();
  const chargeAfterApply = (await db.query("select status from public.charges where id=$1", [charge.chargeId])).rows[0].status;
  assert(chargeAfterApply === "partially_paid", `The charge is ${chargeAfterApply} after 300.00 of 350.00 was applied.`);

  // ---- 5. Corrections: no allocation swap on a payment with credit; a reversal undoes both parts ---------
  const current = await paymentRow(prepaid.paymentId);
  await act();
  await expectDatabaseError(() => rpc("reverse_or_correct_payment", "$1,'allocation_correction','Move it to another charge','succeeded',$2,$3::jsonb,null,$4",
    [prepaid.paymentId, current.version, JSON.stringify([{ chargeId: charge.chargeId, amountMinor: 50000 }]), "friction-correct-0001"]),
  "UNAPPLIED_CASH_CORRECTION_NOT_SUPPORTED");
  await act();
  const reversed = await rpc("reverse_or_correct_payment", "$1,'reversal','The bank returned the check','succeeded',$2,null,null,$3",
    [prepaid.paymentId, current.version, "friction-reverse-0001"]);
  assert(reversed.paymentStatus === "reversed", "The check holding credit could not be reversed.");
  assert(JSON.stringify(await legs(reversed.correctiveJournalTransactionId)) === JSON.stringify([
    { code: "1010", debit: 0, credit: 50000 }, { code: "1100", debit: 10000, credit: 0 }, { code: "2010", debit: 40000, credit: 0 }]),
  "Reversing the check did not take back exactly what it applied and what it still held.");
  assert(await unapplied(prepaid.paymentId) === 0, "A reversed check still holds credit.");
  const chargeAfterReversal = (await db.query(`select c.status, coalesce(sum(pa.amount_minor) filter (where pa.reversed_at is null),0)::int as allocated
    from public.charges c left join public.payment_allocations pa on pa.charge_id=c.id where c.id=$1 group by c.status`, [charge.chargeId])).rows[0];
  assert(chargeAfterReversal.status === "partially_paid" && chargeAfterReversal.allocated === 20000,
    `After the reversal the charge is ${JSON.stringify(chargeAfterReversal)}; only the other check's 200.00 should remain.`);
  await act();
  const reversedReceipt = await rpc("get_payment_receipt", "$1", [current.receipt_document_id]);
  const takenBack = reversedReceipt.postedAdjustments.filter((item) => item.kind === "manual_payment_reversal");
  assert(takenBack.length === 1 && takenBack[0].amountMinor === 50000,
    `The reversed check's receipt shows ${JSON.stringify(takenBack)}; expected the whole 500.00 taken back.`);
  await superuser();
  const ledger = (await db.query(`select coalesce(sum(e.credit_minor-e.debit_minor),0)::int as balance
    from public.journal_entries e join public.ledger_accounts a on a.id=e.ledger_account_id
    where e.organization_id=$1 and a.account_code='2010'`, [org])).rows[0].balance;
  assert(ledger === 10000, `Unapplied credit on the books is ${ledger}; only the second check's 100.00 should remain.`);

  return { preMoveInMessaging: true, landlordNamed: true, backfilled: true, prepaymentHeld: true, partHeld: true, creditApplied: true, reversalSplit: true };
}
