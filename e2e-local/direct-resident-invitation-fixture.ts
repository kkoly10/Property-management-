import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";

const zone = "America/New_York";
const key = () => quote(randomUUID());
export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");

function sql<T>(statement: string): T {
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
  const database = new URL(process.env.CRECY_DIRECT_RESIDENT_E2E_DB_URL ?? "postgresql://invalid.local/test");
  if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || database.pathname !== "/postgres"
    || api.hostname !== "127.0.0.1" || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Direct resident qualification requires its disposable loopback stack.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database.href, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error("The disposable PostgreSQL fixture command failed.");
  return JSON.parse(result.stdout.trim() || "null") as T;
}

function syntheticPdf(label: string) {
  let content = `%PDF-1.4\n% Synthetic ${label}\n`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>"];
  const offsets = objects.map((object, index) => {
    const offset = String(Buffer.byteLength(content)).padStart(10, "0");
    content += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset + " 00000 n ";
  });
  return Buffer.from(`${content}xref\n0 4\n0000000000 65535 f \n${offsets.join("\n")}\ntrailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${Buffer.byteLength(content)}\n%%EOF\n`);
}

interface InvitationScope {
  personId: string;
  householdId: string;
  leaseId: string;
  possessionStatus: string;
  versionId: string;
  pdfSha256: string;
  applications: number;
  authAccounts: { id: string; confirmed: boolean }[];
  relationships: { id: string; userId: string; status: string }[];
  invitations: { id: string; status: string; exactOwner: boolean; exactEmail: boolean }[];
  deliveries: { id: string; userId: string; versionId: string }[];
  activationAudits: number;
  activationEvents: number;
}

interface QueuedInvitation {
  id: string;
  templateCode: string;
  locale: string;
  channel: string;
  status: string;
  recipientUserId: string;
  recipientAddress: string;
  payload: Record<string, unknown>;
  tokenSha256: string;
}

export async function prepareDirectResidentInvitation() {
  const postgres = sql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false },
  });
  const nonce = randomUUID().slice(0, 12);
  async function confirmedIdentity(label: string) {
    const email = `resident-invite-${label}-${nonce}@example.invalid`;
    const password = `fixture-${randomUUID()}`;
    const identity = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    if (identity.error || !identity.data.user?.email_confirmed_at) throw new Error("A disposable confirmed identity is unavailable.");
    return { id: identity.data.user.id, email, password };
  }
  const [owner, otherAccount] = await Promise.all([confirmedIdentity("operator"), confirmedIdentity("unrelated")]);
  const renter = { firstName: "Ari", lastName: "Fixture", household: "Ari fixture household",
    email: `resident-invite-new-${nonce}@example.invalid` };
  const service = <T>(call: string) => sql<T>(`set role service_role; select public.${call};`);
  const setup = <T>(call: string) => sql<T>(`set role authenticated; set request.jwt.claim.sub=${quote(owner.id)};
    select public.${call};`);
  const { organizationId } = service<{ organizationId: string }>(`create_organization_as_actor(${quote(owner.id)},
    'Synthetic direct resident workspace',${quote(`direct-resident-${nonce}`)},'property_manager','US','en-US',${quote(zone)},
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()})`);
  const org = quote(organizationId);
  const book = setup<{ operatingEntityId: string; accountingBookId: string }>(`create_operating_entity_and_book(
    ${org},'Synthetic Direct LLC','Synthetic Direct','US','company','USD','Direct resident book',${key()})`);
  const propertyName = "Synthetic direct resident property";
  const { propertyId } = setup<{ propertyId: string }>(`create_property(${org},${quote(book.operatingEntityId)},${quote(book.accountingBookId)},
    'US_NATIONAL',${quote(propertyName)},'multifamily','26 Fixture Lane',null,'Richmond','VA','23220','US',${quote(zone)},${key()})`);
  const { unitId } = setup<{ unitId: string }>(`create_unit(${org},${quote(propertyId)},null,'Direct Suite','Fixture unit',1,1,700,${key()})`);
  const today = sql<string>(`select to_json((now() at time zone ${quote(zone)})::date);`);

  const title = "Externally signed synthetic lease";
  const bytes = syntheticPdf(nonce);
  const digest = sha256(bytes);
  const grant = setup<{ grantId: string; storageBucket: string; storagePath: string }>(`create_document_upload_grant(
    ${org},'unit',${quote(unitId)},'signed_lease',${quote(title)},'direct-signed.pdf','application/pdf',${bytes.length},${key()})`);
  const stored = await admin.storage.from(grant.storageBucket).upload(grant.storagePath, bytes, { contentType: "application/pdf" });
  expect(stored.error).toBeNull();
  const file = service<{ versionId: string; documentId: string }>(`finalize_document(${quote(owner.id)},${quote(grant.grantId)},${quote(digest)},${key()})`);
  const run = `direct-resident-scan-${randomUUID()}`;
  const job = sql<string>(`update private.document_scan_jobs set status='scanning',attempts=attempts+1,
    claimed_at=now(),worker_run_id=${quote(run)} where organization_id=${org} and document_version_id=${quote(file.versionId)}
    and status='queued' returning to_json(id);`);
  if (!job) throw new Error("The exact synthetic file scan job is unavailable.");
  service(`complete_document_scan_attempt(${quote(job)},${quote(run)},'clean',${quote(digest)},'connected_fixture',${key()})`);

  function readScope(tenancyId: string) {
    const renterAddress = quote(renter.email);
    return sql<InvitationScope>(`select jsonb_build_object('personId',m.person_id,'householdId',t.household_id,'leaseId',l.id,
      'possessionStatus',t.status,'versionId',l.signed_document_version_id,'pdfSha256',dv.sha256_hex,
      'applications',(select count(*) from public.rental_applications a where a.organization_id=t.organization_id),
      'authAccounts',(select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'confirmed',u.email_confirmed_at is not null)),'[]')
        from auth.users u where lower(u.email)=${renterAddress}),
      'relationships',(select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'userId',r.user_id,'status',r.status)),'[]')
        from public.user_relationships r where r.organization_id=t.organization_id and r.relationship_type='resident_person'
        and r.relationship_id=m.person_id),
      'invitations',(select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'status',i.status,
        'exactOwner',i.invited_by=${quote(owner.id)},'exactEmail',i.email=${renterAddress})),'[]') from public.invitations i
        where i.organization_id=t.organization_id and i.relationship_type='resident_person' and i.relationship_id=m.person_id),
      'deliveries',(select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'userId',d.recipient_user_id,'versionId',d.document_version_id)),'[]')
        from public.document_deliveries d join public.document_versions delivered on delivered.organization_id=d.organization_id
        and delivered.id=d.document_version_id where d.organization_id=t.organization_id and delivered.document_id=dv.document_id),
      'activationAudits',(select count(*) from audit.audit_events a where a.organization_id=t.organization_id
        and a.action_code='relationship.activated' and a.after_data->>'relationshipId'=m.person_id::text),
      'activationEvents',(select count(*) from private.outbox_events e where e.organization_id=t.organization_id
        and e.event_type='relationship.activated' and e.payload->>'relationshipId'=m.person_id::text))
      from public.tenancies t join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
      join public.document_versions dv on dv.organization_id=l.organization_id and dv.id=l.signed_document_version_id
      join public.household_members m on m.organization_id=t.organization_id and m.household_id=t.household_id
      where t.organization_id=${org} and t.property_id=${quote(propertyId)} and t.unit_id=${quote(unitId)} and t.id=${quote(tenancyId)};`);
  }

  function readQueuedInvitation(invitationId: string) {
    return sql<QueuedInvitation[]>(`select coalesce(jsonb_agg(jsonb_build_object('id',j.id,'templateCode',j.template_code,'locale',j.locale,
      'channel',j.channel,'status',j.status,'recipientUserId',j.recipient_user_id,'recipientAddress',j.recipient_address,
      'payload',j.payload,'tokenSha256',i.token_hash)),'[]')
      from private.notification_jobs j join public.invitations i on i.organization_id=j.organization_id
      and j.idempotency_key='relationship-invitation:'||i.id::text and i.invitation_type='resident_relationship'
      where j.organization_id=${org} and i.id=${quote(invitationId)};`);
  }

  function providerCounts() {
    return sql<Record<string, number>>(`select jsonb_build_object(
      'stripeConnections',(select count(*) from public.provider_connections),
      'stripePaymentWebhooks',(select count(*) from private.provider_webhook_events),
      'platformBillingWebhooks',(select count(*) from private.platform_billing_events),
      'resendEvents',(select count(*) from private.resend_notification_events),
      'notificationDeliveries',(select count(*) from private.notification_deliveries));`);
  }

  return { postgres, organizationId, propertyId, propertyName, unitId, renter, owner, otherAccount, today,
    pdf: { ...file, title, digest }, readScope, readQueuedInvitation, providerCounts };
}
