import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";

const key = () => quote(randomUUID());
const json = (value) => quote(JSON.stringify(value)) + "::jsonb";

export function seedResidentPaymentReceipts({ sql, actor, command, admin, org, property, episode }, incoming) {
  const oldTenancy = quote(episode.tenancyId);
  const unit = quote(sql(`select unit_id from public.tenancies where organization_id=${org} and id=${oldTenancy};`));
  const [originalDue, handbackDay, nextStart] = sql(`select day-6,day-4,day-2
    from (select (now() at time zone 'America/New_York')::date as day) dates;`).split("|");

  function document(type) {
    const id = key();
    sql(`insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,created_by)
      values(${id},${org},${property},${unit},${quote(type)},'Synthetic receipt journey evidence',${quote(admin.id)});
      insert into public.document_versions(organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,
        sha256_hex,original_filename,uploaded_by,upload_status) values(${org},${id},1,'private-documents',${key()},
        'application/pdf',100,repeat('b',64),'fixture.pdf',${quote(admin.id)},'clean');`);
    return id;
  }

  function rent(schedule, due) {
    sql(`update public.charge_schedules set starts_on=${quote(due)},next_run_on=${quote(due)}
      where organization_id=${org} and id=${quote(schedule)};`);
    const result = JSON.parse(sql(`set role service_role; select public.generate_recurring_charges(
      ${quote(due)},array[${quote(schedule)}]::uuid[],${key()});`));
    assert.equal(result.generatedCount, 1);
    return result.chargeIds[0];
  }

  const oldCharge = rent(episode.chargeScheduleId, originalDue);
  const handback = command(admin, `transition_tenancy_closeout(${org},${oldTenancy},'record_return',0,${quote(handbackDay)},true,${key()})`);
  assert.equal(handback.state, "returned");
  const newEpisode = command(admin, `activate_existing_lease(${org},${property},${unit},
    ${json({ displayName: "Incoming fixture household", members: [{ firstName: "Incoming", lastName: "Fixture",
      email: incoming.email, primaryContact: true, financiallyResponsible: true }] })},
    ${json({ source: "operator_supplied", startDate: nextStart, endDate: "", rentAmountMinor: 120000,
      currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: document("signed_lease").slice(1, -1) })},
    0,${quote(nextStart)},${key()})`);
  const newTenancy = quote(newEpisode.tenancyId);
  const person = sql(`select m.person_id from public.household_members m
    where m.organization_id=${org} and m.household_id=${quote(newEpisode.householdId)};`);
  const token = createHash("sha256").update(randomUUID()).digest("hex");
  command(admin, `invite_relationship_user(${org},${quote(incoming.id)},'resident_person',${quote(person)},
    ${quote(incoming.email)},'en-US','crecy_living',${quote(token)},${quote(token.slice(0, 10))},${key()})`);
  assert.equal(command(incoming, `accept_relationship_invitation(${quote(token)})`).status, "active");
  const newCharge = rent(newEpisode.chargeScheduleId, nextStart);

  const payment = (tenancy, chargeId, label, evidence) => `record_manual_payment(${org},${tenancy},'check',100,'USD',
    now()-interval '1 hour','Synthetic check received by the fixture operator',${evidence},
    ${json([{ chargeId, amountMinor: 100 }])},${label},gen_random_uuid()::text)`;
  const recorded = JSON.parse(actor(admin, `select jsonb_agg(public.${payment(oldTenancy, oldCharge,
    "'SYNTHETIC-FORMER-RECEIPT-'||entry", document("payment_evidence"))}) from generate_series(1,26) entry;`));
  assert.equal(recorded.length, 26);
  const newReceipt = command(admin, payment(newTenancy, newCharge, "'SYNTHETIC-INCOMING-RECEIPT'", document("payment_evidence")));
  const receipts = recorded.toSorted((left, right) => right.paymentId.localeCompare(left.paymentId));

  const accounting = () => sql(`select jsonb_build_object(
    'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.organization_id=${org}),
    'allocations',(select jsonb_agg(to_jsonb(a) order by a.id) from public.payment_allocations a where a.organization_id=${org}),
    'charges',(select jsonb_agg(to_jsonb(c) order by c.id) from public.charges c where c.organization_id=${org}),
    'entries',(select jsonb_agg(to_jsonb(e) order by e.id) from public.journal_entries e where e.organization_id=${org}),
    'journals',(select count(*) from public.journal_transactions j where j.organization_id=${org}),
    'attempts',(select count(*) from public.payment_attempts a where a.organization_id=${org}),
    'audit',(select count(*) from audit.audit_events a where a.organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events o where o.organization_id=${org}));`);
  return { receipts, newReceipt, accounting, originalTenancyId: episode.tenancyId, incomingTenancyId: newEpisode.tenancyId };
}
