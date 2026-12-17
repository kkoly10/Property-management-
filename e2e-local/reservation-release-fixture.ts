import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";

const earlyZone = "Etc/GMT+12";
const lateZone = "Pacific/Kiritimati";
const consent = "esign_consent@1.0.0#260463bcf84a7827";
const key = () => quote(randomUUID());
const json = (value: object) => `${quote(JSON.stringify(value))}::jsonb`;
const photo = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yckcAAAAASUVORK5CYII=", "base64");

export interface ScheduledReservation {
  tenancyId: string;
  leaseId: string;
  chargeScheduleId: string;
  signedDocumentVersionId: string;
  possessionStatus: string;
}

function sql<T>(statement: string): T {
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
  const database = new URL(process.env.CRECY_RESERVATION_RELEASE_E2E_DB_URL ?? "postgresql://invalid.local/test");
  if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || database.pathname !== "/postgres"
    || api.hostname !== "127.0.0.1" || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Reservation release qualification requires its disposable loopback stack.");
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

interface ReleaseSnapshot {
  tenancyStatus: string;
  possessionStart: string;
  leaseStatus: string;
  termStart: string;
  termEnd: string | null;
  signedVersion: string;
  filedTenancy: string;
  schedule: { status: string; firstDue: string; nextRun: string | null };
  moveIn: { state: string; version: number; handedOverOn: string | null };
  financial: { charges: number; attempts: number; payments: number; journals: number; deposits: number };
  closeoutRows: number;
  receipt: { version: number; reference: string; operationId: string; exactOwner: boolean; releasedAt: string } | null;
  auditRows: number;
  eventRows: number;
}

export async function prepareReservationRelease() {
  const postgres = sql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const api = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const admin = createClient(api, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 12);
  const identity = async (role: string) => {
    const email = `release-${role}-${nonce}@example.invalid`;
    const password = `fixture-${randomUUID()}`;
    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (created.error || !created.data.user?.email_confirmed_at) throw new Error("A disposable confirmed identity is unavailable.");
    return { id: created.data.user.id, email, password };
  };
  const [owner, renter] = await Promise.all([identity("owner"), identity("renter")]);
  const service = <T>(call: string) => sql<T>(`set role service_role; select public.${call};`);
  // These fixed local identities prepare a signed fixture. Browser release uses a real Auth session and MFA.
  const setup = <T>(call: string) => sql<T>(`set role authenticated; set request.jwt.claim.sub=${quote(owner.id)};
    set request.jwt.claim.aal='aal2'; set request.jwt.claims=${quote(JSON.stringify({ sub: owner.id, aal: "aal2" }))};
    select public.${call};`);
  const { organizationId } = service<{ organizationId: string }>(`create_organization_as_actor(${quote(owner.id)},
    'Synthetic reservation release',${quote(`reservation-release-${nonce}`)},'property_manager','US','en-US',${quote(earlyZone)},
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()})`);
  const org = quote(organizationId);
  const book = setup<{ operatingEntityId: string; accountingBookId: string }>(`create_operating_entity_and_book(
    ${org},'Fixture Reservations LLC','Fixture Reservations','US','company','USD','Fixture reservation book',${key()})`);
  const { propertyId } = setup<{ propertyId: string }>(`create_property(${org},${quote(book.operatingEntityId)},${quote(book.accountingBookId)},
    'US_NATIONAL','Fixture reservation property','multifamily','21 Fixture Lane',null,'Richmond','VA','23220','US',${quote(earlyZone)},${key()})`);
  const { unitId } = setup<{ unitId: string }>(`create_unit(${org},${quote(propertyId)},null,'Release Suite','Fixture unit',1,1,700,${key()})`);
  const unit = quote(unitId);
  const { beforeDay, start, availableAfter } = sql<{ beforeDay: string; start: string; availableAfter: string }>(`select jsonb_build_object(
    'beforeDay',(now() at time zone ${quote(earlyZone)})::date,'start',(now() at time zone ${quote(lateZone)})::date,
    'availableAfter',(now() at time zone ${quote(lateZone)})::date+1);`);
  expect(beforeDay < start).toBe(true);

  async function storeClean(type: string, title: string, filename: string, mime: string, bytes: Buffer) {
    const digest = createHash("sha256").update(bytes).digest("hex");
    const grant = setup<{ grantId: string; storageBucket: string; storagePath: string }>(`create_document_upload_grant(
      ${org},'unit',${unit},${quote(type)},${quote(title)},${quote(filename)},${quote(mime)},${bytes.length},${key()})`);
    expect((await admin.storage.from(grant.storageBucket).upload(grant.storagePath, bytes, { contentType: mime })).error).toBeNull();
    const file = service<{ versionId: string; documentId: string }>(`finalize_document(${quote(owner.id)},${quote(grant.grantId)},${quote(digest)},${key()})`);
    const run = `reservation-release-scan-${randomUUID()}`;
    // Seed only the exact synthetic claim. The disposable stack may contain jobs from earlier qualifications.
    const job = sql<string>(`update private.document_scan_jobs set status='scanning',attempts=attempts+1,
      claimed_at=now(),worker_run_id=${quote(run)} where organization_id=${org} and document_version_id=${quote(file.versionId)}
      and status='queued' returning to_json(id);`);
    if (!job) throw new Error("The synthetic file scan job was unavailable on the disposable stack.");
    service(`complete_document_scan_attempt(${quote(job)},${quote(run)},'clean',${quote(digest)},'connected_fixture',${key()})`);
    return { ...file, title, digest };
  }

  const image = await storeClean("rental_listing_photo", "Synthetic listing photo", "listing.png", "image/png", photo);
  const listingTitle = `Synthetic no-show rental ${nonce}`;
  const listing = setup<{ listingId: string; publicId: string; version: number }>(`save_rental_listing(${org},${unit},0,${json({
    title: listingTitle, summary: "Synthetic listing to qualify release of a scheduled rental reservation.", rentAmountMinor: 120000,
    availableOn: start, visibility: "unlisted", photos: [{ documentVersionId: image.versionId, altText: "Fixture photo" }],
  })},${key()})`);
  expect(setup(`set_rental_listing_status(${org},${quote(listing.listingId)},${listing.version},'published',${key()})`))
    .toMatchObject({ status: "published", publicId: listing.publicId });

  const title = "Signed synthetic reservation agreement";
  const pdf = await storeClean("rental_agreement_source", title, "reservation.pdf", "application/pdf", syntheticPdf(title));
  const agreement = randomUUID();
  expect(setup(`issue_rental_agreement(${org},${quote(agreement)},${unit},${quote(pdf.versionId)},array[${quote(renter.email)}]::text[],14,true)`))
    .toMatchObject({ status: "open" });
  for (const [actor, name, status] of [[owner, "Synthetic Reservation Owner", "open"], [renter, "Synthetic Renter", "executed"]] as const) {
    expect(service(`sign_rental_agreement(${quote(actor.id)},${quote(agreement)},${quote(pdf.versionId)},${quote(pdf.digest)},
        ${quote(name)},${quote(consent)},true,true)`)).toMatchObject({ status });
  }
  expect(setup(`file_executed_rental_agreement(${org},${quote(agreement)})`)).toMatchObject({ documentId: pdf.documentId, tenancyId: null });

  function advancePropertyDay() {
    // Select a zone currently on the scheduled day. Earlier zones cover a fixture spanning local midnight.
    const changed = sql<string>(`with matching as (
      select name from (values (1,${quote(lateZone)}),(2,'Pacific/Auckland'),(3,'UTC')) zones(priority,name)
      where (now() at time zone name)::date=${quote(start)}::date order by priority limit 1
    ) update public.properties set time_zone=(select name from matching)
      where organization_id=${org} and id=${quote(propertyId)} and exists (select 1 from matching) returning to_json(time_zone);`);
    expect(changed).toBeTruthy();
  }

  function snapshot(recorded: ScheduledReservation) {
    const tenancy = quote(recorded.tenancyId);
    return sql<ReleaseSnapshot>(`select jsonb_build_object('tenancyStatus',t.status,'possessionStart',t.possession_start,
      'leaseStatus',l.status,'termStart',l.start_date,'termEnd',l.end_date,'signedVersion',l.signed_document_version_id,'filedTenancy',d.tenancy_id,
      'schedule',jsonb_build_object('status',s.status,'firstDue',s.starts_on,'nextRun',s.next_run_on),
      'moveIn',jsonb_build_object('state',m.state,'version',m.version,'handedOverOn',m.handed_over_on),
      'financial',jsonb_build_object('charges',(select count(*) from public.charges c where c.organization_id=t.organization_id and c.tenancy_id=t.id),
        'attempts',(select count(*) from public.payment_attempts a join public.payments p
          on p.organization_id=a.organization_id and p.id=a.payment_id where p.organization_id=t.organization_id and p.tenancy_id=t.id),
        'payments',(select count(*) from public.payments p where p.organization_id=t.organization_id and p.tenancy_id=t.id),
        'journals',(select count(*) from public.journal_entries j where j.organization_id=t.organization_id and j.tenancy_id=t.id),
        'deposits',(select count(*) from private.tenancy_deposit_entries e where e.organization_id=t.organization_id and e.tenancy_id=t.id)),
      'closeoutRows',(select count(*) from private.tenancy_closeouts c where c.organization_id=t.organization_id and c.tenancy_id=t.id),
      'receipt',case when r.tenancy_id is not null then jsonb_build_object('version',r.move_in_version,'reference',r.evidence_reference,'operationId',r.operation_id,
        'exactOwner',r.actor_user_id=${quote(owner.id)},'releasedAt',r.released_at) end,
      'auditRows',(select count(*) from audit.audit_events a where a.organization_id=t.organization_id and a.resource_id=t.id
        and a.action_code='tenancy.reservation_released' and a.correlation_id=r.operation_id),
      'eventRows',(select count(*) from private.outbox_events e where e.organization_id=t.organization_id and e.aggregate_id=t.id
        and e.event_type='tenancy.reservation_released' and e.correlation_id=r.operation_id))
      from public.tenancies t join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
      join public.charge_schedules s on s.organization_id=t.organization_id and s.tenancy_id=t.id and s.id=${quote(recorded.chargeScheduleId)}
      join public.document_versions dv on dv.organization_id=l.organization_id and dv.id=l.signed_document_version_id
      join public.documents d on d.organization_id=dv.organization_id and d.id=dv.document_id
      join private.tenancy_move_in m on m.organization_id=t.organization_id and m.tenancy_id=t.id
      left join private.tenancy_reservation_releases r on r.organization_id=t.organization_id and r.tenancy_id=t.id
      where t.organization_id=${org} and t.id=${tenancy};`);
  }

  function readNoShowEvent(recorded: ScheduledReservation, operationId: string) {
    const tenancy = quote(recorded.tenancyId);
    const operation = quote(operationId);
    return sql<{ actorId: string; operationId: string; date: string; action: string;
      receipt: { tenancyId: string; version: number; state: string }; auditRows: number; eventRows: number } | null>(`begin read only;
      select jsonb_build_object('actorId',m.actor_user_id,'operationId',m.operation_id,'date',m.event_on,
        'action',m.action,'receipt',m.receipt,
        'auditRows',(select count(*) from audit.audit_events a where a.organization_id=${org} and a.resource_id=m.tenancy_id
          and a.correlation_id=m.operation_id and a.action_code='tenancy.move_in_no_show'),
        'eventRows',(select count(*) from private.outbox_events e where e.organization_id=${org} and e.aggregate_id=m.tenancy_id
          and e.correlation_id=m.operation_id and e.event_type='tenancy.move_in_no_show'))
      from private.tenancy_move_in_events m join public.tenancies t on t.id=m.tenancy_id
      where t.organization_id=${org} and m.tenancy_id=${tenancy} and m.operation_id=${operation}; commit;`);
  }

  function generateAfterRelease(recorded: ScheduledReservation) {
    return service<{ generatedCount: number }>(`generate_recurring_charges(${quote(availableAfter)},
      array[${quote(recorded.chargeScheduleId)}]::uuid[],${key()})`);
  }

  function recordExternalDeposit(recorded: ScheduledReservation, amountMinor: number) {
    const deposit = (version: number, entry: object) => setup(`record_tenancy_deposit_entry(${org},${quote(recorded.tenancyId)},
      ${version},${key()},${json({ ...entry, amountMinor, effectiveOn: beforeDay })})`);
    deposit(0, { kind: "obligation" });
    deposit(1, { kind: "receipt", custodian: "Synthetic external deposit custodian", reference: "Synthetic deposit receipt", confirmed: true });
  }

  function fundedSnapshot(recorded: ScheduledReservation) {
    const tenancy = quote(recorded.tenancyId);
    const accounting = sql<{ receivableMinor: number; journals: object[]; providerCounters: Record<string, number> }>(`select jsonb_build_object(
      'receivableMinor',(select coalesce(sum(e.debit_minor-e.credit_minor),0) from public.journal_entries e
        join public.ledger_accounts a on a.organization_id=e.organization_id and a.id=e.ledger_account_id
        where e.organization_id=${org} and e.tenancy_id=${tenancy} and a.account_code='1100'),
      'journals',(select coalesce(jsonb_agg(to_jsonb(e) order by e.id),'[]'::jsonb) from public.journal_entries e
        where e.organization_id=${org} and e.tenancy_id=${tenancy}),
      'providerCounters',jsonb_build_object('connections',(select count(*) from public.provider_connections c where c.organization_id=${org}),
        'paymentWebhooks',(select count(*) from private.provider_webhook_events e where e.organization_id=${org}),
        'settlements',(select count(*) from public.settlement_batches b where b.organization_id=${org}),
        'deliveries',(select count(*) from private.notification_deliveries d join private.notification_jobs j on j.id=d.notification_job_id
          where j.organization_id=${org})));`);
    return { reservation: snapshot(recorded), accounting,
      deposit: setup<{ heldMinor: string; obligationMinor: string }>(`get_tenancy_deposit(${org},${tenancy})`) };
  }

  return { postgres, organizationId, propertyId, unitId, owner, renter, start, availableAfter,
    pdf, agreement, listing: { ...listing, title: listingTitle }, advancePropertyDay, snapshot, readNoShowEvent, generateAfterRelease,
    recordExternalDeposit, fundedSnapshot };
}
