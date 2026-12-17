import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";

export interface RecordedEpisode {
  tenancyId: string;
  leaseId: string;
  householdId: string;
  receivableAccountId: string;
  chargeScheduleId: string;
  signedDocumentVersionId: string;
  possessionStatus: string;
}

const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yckcAAAAASUVORK5CYII=", "base64");
const zone = "America/New_York";
const key = () => quote(randomUUID());
const json = (value: object) => `${quote(JSON.stringify(value))}::jsonb`;
const sha256 = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

function sql<T>(statement: string): T {
  const database = new URL(process.env.CRECY_REPEAT_TENANCY_E2E_DB_URL ?? "postgresql://invalid.local/test");
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
  if (database.hostname !== "127.0.0.1" || database.protocol !== "postgresql:" || database.pathname !== "/postgres"
    || api.hostname !== "127.0.0.1" || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Repeat tenancy qualification requires a disposable loopback stack.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database.href, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return JSON.parse(result.stdout.trim() || "null") as T;
}

function syntheticPdf(title: string) {
  let content = `%PDF-1.4\n% Synthetic ${title}\n`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"];
  const offsets = objects.map((object, index) => {
    const offset = String(Buffer.byteLength(content)).padStart(10, "0");
    content += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset + " 00000 n ";
  });
  return Buffer.from(`${content}xref\n0 4\n0000000000 65535 f \n${offsets.join("\n")}\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(content)}\n%%EOF\n`);
}

export async function prepareRepeatTenancy() {
  const postgres = sql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const nonce = randomUUID().slice(0, 12);
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const identity = async (label: string) => {
    const email = `repeat-${label.toLowerCase()}-${nonce}@example.invalid`;
    const password = `fixture-${randomUUID()}`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user?.email_confirmed_at) throw new Error("Synthetic tenancy identity was unavailable.");
    return { id: created.data.user.id, email, password };
  };
  const owner = await identity("owner");
  const people = await Promise.all(["Ana", "Alma", "Rosa"].map(async (name) => ({
    ...await identity(name), name, household: `${name} fixture household`,
  })));
  const as = <T>(actor: string, call: string) => sql<T>(
    `set role authenticated; set request.jwt.claim.sub=${quote(actor)}; select public.${call};`,
  );
  const op = <T>(call: string) => as<T>(owner.id, call);
  const service = <T>(call: string) => sql<T>(`set role service_role; select public.${call};`);
  const { organizationId } = service<{ organizationId: string }>(`create_organization_as_actor(${quote(owner.id)},'Repeat tenancy fixture',
    ${quote(`repeat-${nonce}`)},'property_manager','US','en-US',${quote(zone)},
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()})`);
  function createAlternateWorkspace() {
    return service<{ organizationId: string }>(`create_organization_as_actor(${quote(owner.id)},'Repeat tenancy alternate',
      ${quote(`repeat-alt-${nonce}`)},'property_manager','US','en-US',${quote(zone)},
      'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()})`).organizationId;
  }
  const org = quote(organizationId);
  const book = op<{ operatingEntityId: string; accountingBookId: string }>(`create_operating_entity_and_book(
    ${org},'Synthetic Repeat LLC','Synthetic Repeat','US','company','USD','Repeat tenancy book',${key()})`);
  const { propertyId } = op<{ propertyId: string }>(`create_property(${org},${quote(book.operatingEntityId)},${quote(book.accountingBookId)},
    'US_NATIONAL','Repeat tenancy fixture property','multifamily','20 Fixture Lane',null,'Richmond','VA','23220','US',${quote(zone)},${key()})`);
  const { unitId } = op<{ unitId: string }>(`create_unit(${org},${quote(propertyId)},null,'Repeat Suite','Fixture unit',1,1,700,${key()})`);
  const unit = quote(unitId);
  const dates = sql<{ today: string; nextAvailability: string[]; terms: { start: string; returned: string | null }[] }>(
    `select jsonb_build_object('today',d,'nextAvailability',jsonb_build_array(d+1,d+2),'terms',jsonb_build_array(
      jsonb_build_object('start',d-62,'returned',d-31),jsonb_build_object('start',d-28,'returned',d-13),
      jsonb_build_object('start',d-10,'returned',null))) from (select (now() at time zone ${quote(zone)})::date d) dates;`,
  );

  async function storeClean(documentType: string, title: string, filename: string, mime: string, bytes: Buffer) {
    const digest = sha256(bytes);
    const grant = op<{ grantId: string; storageBucket: string; storagePath: string }>(`create_document_upload_grant(
      ${org},'unit',${unit},${quote(documentType)},${quote(title)},${quote(filename)},${quote(mime)},${bytes.length},${key()})`);
    const uploaded = await admin.storage.from(grant.storageBucket).upload(grant.storagePath, bytes, { contentType: mime });
    expect(uploaded.error).toBeNull();
    const file = service<{ versionId: string; documentId: string }>(`finalize_document(${quote(owner.id)},${quote(grant.grantId)},${quote(digest)},${key()})`);
    const run = `repeat-fixture-scan-${randomUUID()}`;
    const { jobs } = service<{ jobs: { documentScanJobId: string; documentVersionId: string }[] }>(`claim_document_scan_jobs(15,${quote(run)})`);
    const job = jobs.find(({ documentVersionId }) => documentVersionId === file.versionId);
    if (!job) throw new Error("Synthetic clean scan job missing.");
    service(`complete_document_scan_attempt(${quote(job.documentScanJobId)},${quote(run)},'clean',${quote(digest)},'connected_fixture',${key()})`);
    return { ...file, title, digest };
  }
  const photo = await storeClean("rental_listing_photo", "Repeat tenancy photo", "listing.png", "image/png", image);
  const title = `Synthetic repeat tenancy ${nonce}`;
  const draft = op<{ listingId: string; publicId: string; version: number }>(`save_rental_listing(${org},${unit},0,${json({
    title, summary: "Synthetic listing from the repeat-tenancy browser qualification.", rentAmountMinor: 120000,
    availableOn: dates.today, visibility: "unlisted", photos: [{ documentVersionId: photo.versionId, altText: "Fixture image" }],
  })},${key()})`);
  expect(op(`set_rental_listing_status(${org},${quote(draft.listingId)},${draft.version},'published',${key()})`)).toMatchObject({ status: "published" });

  const episodes = [];
  for (const [index, person] of people.entries()) {
    const fileTitle = `Reviewed signed lease ${index + 1}`;
    const pdf = await storeClean("signed_lease", fileTitle, `lease-${index + 1}.pdf`, "application/pdf", syntheticPdf(fileTitle));
    episodes.push({ ...dates.terms[index], person, pdf, rent: 120000 + index * 2000, paid: 5000 + index * 1000 });
  }

  function connectAndCharge(receipt: RecordedEpisode, person: typeof people[number], start: string) {
    const personId = sql<string>(`select to_json(person_id) from public.household_members
      where organization_id=${org} and household_id=${quote(receipt.householdId)};`);
    const invitation = sha256(randomUUID());
    const invited = op<{ invitationId: string }>(`invite_relationship_user(${org},${quote(person.id)},'resident_person',${quote(personId)},
      ${quote(person.email)},'en-US','crecy_living',${quote(invitation)},${quote(invitation.slice(0, 10))},${key()})`);
    expect(invited.invitationId).toBeTruthy();
    expect(as(person.id, `accept_relationship_invitation(${quote(invitation)})`)).toMatchObject({ status: "active" });
    const deliveries = sql<{ id: string; version: string }[]>(`select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'version',d.document_version_id)),'[]')
      from public.document_deliveries d where d.organization_id=${org} and d.recipient_user_id=${quote(person.id)};`);
    expect(deliveries).toEqual([{ id: expect.any(String), version: receipt.signedDocumentVersionId }]);
    const charge = service<{ generatedCount: number; chargeIds: string[] }>(`generate_recurring_charges(
      ${quote(start)},array[${quote(receipt.chargeScheduleId)}]::uuid[],${key()})`);
    expect(charge.generatedCount).toBe(1);
    return { deliveryId: deliveries[0].id, chargeId: charge.chargeIds[0] };
  }

  function readEpisodeInspection(inspectionId: string) {
    const id = quote(inspectionId);
    return sql<{
      tenancyId: string; purpose: "move_in" | "move_out"; observedOn: string; notes: string; version: number; finalizedAt: string;
      checklist: { label: string; condition: string; notes: string }[];
      deliveries: { id: string; relationshipId: string; recipientId: string; decision: string; comment: string;
        operationId: string; deliveredAt: string; respondedAt: string }[];
      finalizedAudits: number; deliveryAudits: number; responseAudits: number;
    }>(`begin read only; select jsonb_build_object(
      'tenancyId',i.tenancy_id,'purpose',i.purpose,'observedOn',i.observed_on,'notes',i.notes,'version',i.version,'finalizedAt',i.finalized_at,
      'checklist',i.checklist,'deliveries',(select jsonb_agg(jsonb_build_object('id',d.id,'relationshipId',d.relationship_id,'recipientId',d.recipient_user_id,
        'decision',r.decision,'comment',r.comment,'operationId',r.operation_id,
        'deliveredAt',d.delivered_at,'respondedAt',r.recorded_at) order by d.id)
        from private.condition_inspection_deliveries d left join private.condition_inspection_responses r on r.delivery_id=d.id
        where d.inspection_id=i.id),
      'finalizedAudits',(select count(*) from audit.audit_events a where a.organization_id=i.organization_id and a.resource_id=i.id
        and a.action_code='tenancy.condition_inspection_finalized'),
      'deliveryAudits',(select count(*) from audit.audit_events a where a.organization_id=i.organization_id and a.resource_id=i.id
        and a.action_code='condition_inspection.delivered'),
      'responseAudits',(select count(*) from audit.audit_events a where a.organization_id=i.organization_id and a.resource_id=i.id
        and a.action_code='condition_inspection.responded'))
      from private.tenancy_condition_inspections i join public.tenancies t on t.organization_id=i.organization_id and t.id=i.tenancy_id
      where i.organization_id=${org} and i.id=${id} and t.unit_id=${unit}; commit;`);
  }

  function recordEpisodeInspection(recorded: RecordedEpisode, person: typeof people[number], observedOn: string, purpose: "move_in" | "move_out") {
    const inspectionId = randomUUID();
    const tenancy = quote(recorded.tenancyId);
    const inspection = quote(inspectionId);
    const finding = "Hall closet latch";
    const notes = `Private condition notes for the ${person.name} fixture household and its own ${purpose} inspection.`;
    const checklist = [{ label: finding, condition: "worn", notes: "" }];
    const save = (version: number, finalize: boolean) => op(`save_tenancy_condition_inspection(
      ${org},${tenancy},${inspection},${version},${key()},${quote(purpose)},${quote(observedOn)},${json(checklist)},${quote(notes)},${finalize})`);
    expect(save(0, false)).toMatchObject({ id: inspectionId, version: 1, finalizedAt: null });
    expect(save(1, true)).toMatchObject({ id: inspectionId, version: 2, finalizedAt: expect.any(String) });

    const relationshipId = sql<string>(`select to_json(r.id) from public.user_relationships r
      join public.household_members h on h.organization_id=r.organization_id and h.person_id=r.relationship_id
      where r.organization_id=${org} and r.user_id=${quote(person.id)} and r.relationship_type='resident_person'
        and r.status='active' and h.household_id=${quote(recorded.householdId)};`);
    const recipients = op<{ relationshipId: string }[]>(`get_condition_inspection_delivery_options(${org},${tenancy},${inspection})`);
    expect(recipients.map((recipient) => recipient.relationshipId)).toEqual([relationshipId]);
    const deliveryId = sql<string>(`set role authenticated; set request.jwt.claim.sub=${quote(owner.id)};
      select to_json(public.deliver_condition_inspection(${org},${tenancy},${inspection},${quote(relationshipId)}));`);
    expect(deliveryId).toMatch(/^[0-9a-f-]{36}$/);
    const decision = purpose === "move_out" ? "disagreed" : "acknowledged";
    const comment = `Separate ${person.name} fixture response about the hall closet latch.`;
    const operationId = randomUUID();
    as(person.id, `respond_to_condition_inspection(${quote(deliveryId)},${quote(decision)},${quote(comment)},${quote(operationId)})`);

    const receipt = readEpisodeInspection(inspectionId);
    expect(receipt).toEqual({
      tenancyId: recorded.tenancyId, purpose, observedOn, notes, checklist, version: 2, finalizedAt: expect.any(String),
      deliveries: [{ id: deliveryId, relationshipId, recipientId: person.id, decision, comment, operationId,
        deliveredAt: expect.any(String), respondedAt: expect.any(String) }],
      finalizedAudits: 1, deliveryAudits: 1, responseAudits: 1,
    });
    return { inspectionId, finding, deliveryId, decision, comment, receipt };
  }

  function readResidentInspection(actorId: string, deliveryId: string) {
    return as<{ deliveryId: string; notes: string; decision: string; comment: string } | null>(
      actorId, `get_my_condition_inspection(${quote(deliveryId)})`,
    );
  }

  async function recordPayment(tenancyId: string, chargeId: string, amountMinor: number) {
    const receiptTitle = `Synthetic check remittance ${tenancyId}`;
    const evidence = await storeClean("payment_evidence", receiptTitle, "check.pdf", "application/pdf", syntheticPdf(receiptTitle));
    const result = op<{ receiptDocumentId: string; paymentId: string }>(`record_manual_payment(${org},${quote(tenancyId)},'check',${amountMinor},'USD',
      now(),'Synthetic check for the repeat-tenancy fixture',${quote(evidence.documentId)},
      ${json([{ chargeId, amountMinor }])},${quote(`repeat-${tenancyId}`)},${key()})`);
    expect(result.receiptDocumentId).toMatch(/^[0-9a-f-]{36}$/);
    return result;
  }

  function storeFinalCheckEvidence() {
    const title = "Synthetic final check after handback";
    return storeClean("payment_evidence", title, "final-check.pdf", "application/pdf", syntheticPdf(title));
  }

  async function inviteReadOnlyAuditor() {
    const auditor = await identity("auditor");
    const token = sha256(randomUUID());
    const invitation = op<{ membershipId: string }>(`invite_staff_member(${org},${quote(auditor.id)},${quote(auditor.email)},
      'read_only_auditor',array[${quote(propertyId)}]::uuid[],now(),null,false,'en-US',${quote(token)},
      ${quote(token.slice(0, 10))},'Synthetic review of the exact property',${key()})`);
    expect(as(auditor.id, `accept_staff_invitation(${quote(token)})`)).toMatchObject({ membershipId: invitation.membershipId, status: "active" });
    return auditor;
  }

  function readManualPayment(paymentId: string) {
    return sql<Record<string, unknown>>(`select jsonb_build_object(
      'accountingBookId',p.accounting_book_id,'tenancyId',p.tenancy_id,'receivableAccountId',p.receivable_account_id,
      'actor',p.created_by,'amountMinor',p.amount_minor,'source',p.payment_source,'status',p.status,
      'reconciliationStatus',p.reconciliation_status,'receiptDocumentId',p.receipt_document_id,'receiptTenancyId',r.tenancy_id,
      'evidenceDocumentId',p.manual_evidence_document_id,'evidenceUnitId',d.unit_id,'reference',p.manual_external_reference,
      'allocations',(select jsonb_agg(jsonb_build_object('chargeId',a.charge_id,'amountMinor',a.amount_minor))
        from public.payment_allocations a where a.organization_id=p.organization_id and a.payment_id=p.id and a.reversed_at is null),
      'entries',(select jsonb_agg(jsonb_build_object('account',a.account_code,'debit',e.debit_minor,'credit',e.credit_minor,
        'book',e.accounting_book_id,'property',e.property_id,'unit',e.unit_id,'tenancy',e.tenancy_id,'receivable',e.receivable_account_id)
        order by a.account_code) from public.journal_entries e join public.ledger_accounts a
        on a.organization_id=e.organization_id and a.accounting_book_id=e.accounting_book_id and a.id=e.ledger_account_id
        where e.organization_id=p.organization_id and e.journal_transaction_id=p.journal_transaction_id))
      from public.payments p join public.documents r on r.organization_id=p.organization_id and r.id=p.receipt_document_id
      join public.documents d on d.organization_id=p.organization_id and d.id=p.manual_evidence_document_id
      where p.organization_id=${org} and p.id=${quote(paymentId)};`);
  }

  function manualPaymentOperationEvidence(operationKey: string, alternateId: string, reference: string) {
    const organizations = `(${org},${quote(alternateId)})`;
    return sql<{
      operations: { organizationId: string; actorId: string; status: number; receipt: unknown }[];
      payments: number; journals: number; receipts: number; allocations: number; auditCount: number; outboxCount: number;
    }>(`begin read only; with matching_payment as (
      select p.id,p.organization_id,p.receipt_document_id from public.payments p
      where p.organization_id in ${organizations} and p.manual_external_reference=${quote(reference)}
    ) select jsonb_build_object(
      'operations',(select coalesce(jsonb_agg(jsonb_build_object('organizationId',r.organization_id,'actorId',r.actor_user_id,
        'status',r.response_status,'receipt',r.response_body) order by r.organization_id,r.actor_user_id),'[]')
        from private.idempotency_records r where r.organization_id in ${organizations} and r.route='RecordManualPayment'
          and r.idempotency_key=${quote(operationKey)}),
      'payments',(select count(*) from matching_payment),
      'journals',(select count(*) from public.journal_transactions j where j.organization_id in ${organizations}
        and j.idempotency_key=${quote(`manual-payment:${operationKey}`)}),
      'receipts',(select count(*) from public.documents d join matching_payment p
        on p.organization_id=d.organization_id and p.receipt_document_id=d.id and d.document_type='payment_receipt'),
      'allocations',(select count(*) from public.payment_allocations a join matching_payment p
        on p.organization_id=a.organization_id and p.id=a.payment_id),
      'auditCount',(select count(*) from audit.audit_events a join matching_payment p
        on p.organization_id=a.organization_id and a.resource_id in (p.id,p.receipt_document_id)
        where a.action_code in ('manual_payment.recorded','payment.allocated','receipt.generated')),
      'outboxCount',(select count(*) from private.outbox_events o join matching_payment p
        on p.organization_id=o.organization_id and o.aggregate_id in (p.id,p.receipt_document_id)
        where o.event_type in ('manual_payment.recorded','payment.allocated','receipt.generated','reconciliation_exception.created'))); commit;`);
  }

  function trace() {
    return sql<{ episodes: unknown[]; overlaps: number; handovers: number; handbacks: number; unbalanced: number }>(`select jsonb_build_object(
      'episodes',(select coalesce(jsonb_agg(jsonb_build_object('tenancy',t.id,'lease',l.id,'household',t.household_id,'receivable',s.receivable_account_id,
        'schedule',s.id,'scheduleState',s.status,'signedVersion',l.signed_document_version_id,'status',t.status,'start',l.start_date,'end',l.end_date,
        'returned',c.returned_on) order by t.possession_start),'[]') from public.tenancies t
        join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
        join public.charge_schedules s on s.organization_id=t.organization_id and s.tenancy_id=t.id
        left join private.tenancy_closeouts c on c.organization_id=t.organization_id and c.tenancy_id=t.id where t.unit_id=${unit}),
      'overlaps',(select count(*) from public.tenancies a join public.tenancies b on a.unit_id=b.unit_id and a.id<b.id
        left join private.tenancy_closeouts ac on ac.organization_id=a.organization_id and ac.tenancy_id=a.id
        left join private.tenancy_closeouts bc on bc.organization_id=b.organization_id and bc.tenancy_id=b.id where a.unit_id=${unit}
        and daterange(a.possession_start,ac.returned_on,'[]') && daterange(b.possession_start,bc.returned_on,'[]')),
      'handovers',(select count(*) from audit.audit_events where organization_id=${org} and action_code='tenancy.move_in_handover'),
      'handbacks',(select count(*) from audit.audit_events where organization_id=${org} and action_code='tenancy.possession_returned'),
      'unbalanced',(select count(*) from (select journal_transaction_id from public.journal_entries where organization_id=${org}
        group by journal_transaction_id having sum(debit_minor)<>sum(credit_minor)) mismatches));`);
  }

  function activationEvidence(operationKey: string) {
    return sql<{ tenancies: number; leases: number; schedules: number; leaseAudits: number; receipt: RecordedEpisode }>(`select jsonb_build_object(
      'tenancies',(select count(*) from public.tenancies where organization_id=${org} and unit_id=${unit}),
      'leases',(select count(*) from public.leases where organization_id=${org} and unit_id=${unit}),
      'schedules',(select count(*) from public.charge_schedules s join public.tenancies t
        on t.organization_id=s.organization_id and t.id=s.tenancy_id where t.organization_id=${org} and t.unit_id=${unit}),
      'leaseAudits',(select count(*) from audit.audit_events where organization_id=${org} and action_code='lease.recorded'),
      'receipt',(select response_body from private.idempotency_records where organization_id=${org} and actor_user_id=${quote(owner.id)}
        and route='ActivateExistingLease' and idempotency_key=${quote(operationKey)} and state='completed'));`);
  }

  function handoverEvidence(tenancyId: string) {
    return sql<{ terms: unknown; handover: unknown; event: unknown; events: number; audits: number; outbox: number }>(
      `begin read only; select jsonb_build_object(
        'terms',jsonb_build_object('tenancyStatus',t.status,'possessionStart',t.possession_start,'possessionEnd',t.possession_end,
          'lease',l.id,'leaseStart',l.start_date,'leaseEnd',l.end_date,'signedVersion',l.signed_document_version_id,'rentMinor',l.rent_amount_minor,
          'schedule',s.id,'scheduleStart',s.starts_on,'scheduleEnd',s.ends_on,'nextRun',s.next_run_on,'scheduleState',s.status),
        'handover',case when m.tenancy_id is not null then jsonb_build_object('state',m.state,'version',m.version,'date',m.handed_over_on,
          'keys',m.keys_transferred,'condition',m.condition_reference) end,
        'event',(select jsonb_build_object('operationId',e.operation_id,'actorId',e.actor_user_id,'action',e.action,
          'date',e.event_on,'digest',e.request_digest,'receipt',e.receipt) from private.tenancy_move_in_events e
          where e.tenancy_id=t.id and e.action='handover'),
        'events',(select count(*) from private.tenancy_move_in_events e where e.tenancy_id=t.id and e.action='handover'),
        'audits',(select count(*) from audit.audit_events a where a.organization_id=t.organization_id and a.resource_id=t.id
          and a.action_code='tenancy.move_in_handover'),
        'outbox',(select count(*) from private.outbox_events e where e.organization_id=t.organization_id and e.aggregate_id=t.id
          and e.event_type='tenancy.move_in_handover')
      ) from public.tenancies t join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
      join public.charge_schedules s on s.organization_id=t.organization_id and s.tenancy_id=t.id and s.charge_type='rent'
      left join private.tenancy_move_in m on m.organization_id=t.organization_id and m.tenancy_id=t.id
      where t.organization_id=${org} and t.unit_id=${unit} and t.id=${quote(tenancyId)}; commit;`);
  }

  function handbackEvidence(tenancyId: string) {
    return sql<{ preserved: unknown; closeout: unknown; scheduleState: string; nextRun: string | null;
      tenancyStatus: string; receipts: unknown[]; audits: number; outbox: number }>(`begin read only; select jsonb_build_object(
      'preserved',jsonb_build_object('lease',jsonb_build_object('id',l.id,'start',l.start_date,'end',l.end_date,
        'signedVersion',l.signed_document_version_id,'status',l.status,'rentMinor',l.rent_amount_minor),
        'schedule',jsonb_build_object('id',s.id,'start',s.starts_on,'end',s.ends_on,'currency',s.currency_code,'cadence',s.cadence,'amount',s.amount_minor),
        'charges',(select sha256(convert_to(coalesce(jsonb_agg(to_jsonb(c) order by c.id),'[]')::text,'UTF8'))::text
          from public.charges c where c.organization_id=t.organization_id and c.tenancy_id=t.id),
        'entries',(select sha256(convert_to(coalesce(jsonb_agg(to_jsonb(j) order by j.id),'[]')::text,'UTF8'))::text
          from public.journal_entries j where j.organization_id=t.organization_id and j.tenancy_id=t.id)),
      'closeout',case when c.tenancy_id is not null then jsonb_build_object('version',c.version,'date',c.returned_on,'actorId',c.updated_by,'state',c.state) end,
      'tenancyStatus',t.status,'scheduleState',s.status,'nextRun',s.next_run_on,
      'receipts',(select coalesce(jsonb_agg(jsonb_build_object('key',r.idempotency_key,'actorId',r.actor_user_id,'result',r.response_body)
        order by r.idempotency_key),'[]') from private.idempotency_records r where r.organization_id=t.organization_id and r.resource_id=t.id
        and r.route='TransitionTenancyCloseout' and r.state='completed'),
      'audits',(select count(*) from audit.audit_events a where a.organization_id=t.organization_id and a.resource_id=t.id
        and a.action_code='tenancy.possession_returned'),
      'outbox',(select count(*) from private.outbox_events e where e.organization_id=t.organization_id and e.aggregate_id=t.id
        and e.event_type='tenancy.possession_returned'))
      from public.tenancies t join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
      join public.charge_schedules s on s.organization_id=t.organization_id and s.tenancy_id=t.id and s.charge_type='rent'
      left join private.tenancy_closeouts c on c.organization_id=t.organization_id and c.tenancy_id=t.id
      where t.organization_id=${org} and t.unit_id=${unit} and t.id=${quote(tenancyId)}; commit;`);
  }

  return { postgres, owner, organizationId, accountingBookId: book.accountingBookId, propertyId, unitId, episodes, title,
    publicId: draft.publicId, futureDates: dates.nextAvailability, connectAndCharge, recordPayment, storeFinalCheckEvidence,
    recordEpisodeInspection, readEpisodeInspection, readResidentInspection,
    inviteReadOnlyAuditor, readManualPayment, createAlternateWorkspace, manualPaymentOperationEvidence,
    trace, activationEvidence, handoverEvidence, handbackEvidence };
}
