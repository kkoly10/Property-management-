import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";

const zone = "America/New_York";
const key = () => quote(randomUUID());
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+yckcAAAAASUVORK5CYII=", "base64");

function sql<T>(statement: string): T {
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
  const database = new URL(process.env.CRECY_FUTURE_LISTING_E2E_DB_URL ?? "postgresql://invalid.local/test");
  if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || database.pathname !== "/postgres"
    || api.hostname !== "127.0.0.1" || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Future listing qualification requires its disposable loopback stack.");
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

interface ListingSnapshot {
  status: "draft" | "published" | "paused";
  publicId: string;
  availableOn: string;
  version: number;
  photoVersion: string;
  reservationPauses: { tenancyId: string; version: number }[];
}

export async function prepareFutureListingReservation() {
  const postgres = sql<string>("select to_json(current_setting('server_version'));");
  expect(postgres).toMatch(/^17\./);
  const admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, {
    auth: { persistSession: false },
  });
  const nonce = randomUUID().slice(0, 12);
  const email = `future-listing-owner-${nonce}@example.invalid`;
  const password = `fixture-${randomUUID()}`;
  const identity = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (identity.error || !identity.data.user?.email_confirmed_at) throw new Error("A disposable confirmed owner is unavailable.");
  const owner = { id: identity.data.user.id, email, password };
  const service = <T>(call: string) => sql<T>(`set role service_role; select public.${call};`);
  const setup = <T>(call: string) => sql<T>(`set role authenticated; set request.jwt.claim.sub=${quote(owner.id)};
    select public.${call};`);
  const { organizationId } = service<{ organizationId: string }>(`create_organization_as_actor(${quote(owner.id)},
    'Synthetic successor listing',${quote(`successor-listing-${nonce}`)},'property_manager','US','en-US',${quote(zone)},
    'operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',${key()})`);
  const org = quote(organizationId);
  const book = setup<{ operatingEntityId: string; accountingBookId: string }>(`create_operating_entity_and_book(
    ${org},'Synthetic Successor LLC','Synthetic Successor','US','company','USD','Successor listing book',${key()})`);
  const { propertyId } = setup<{ propertyId: string }>(`create_property(${org},${quote(book.operatingEntityId)},${quote(book.accountingBookId)},
    'US_NATIONAL','Synthetic successor property','multifamily','25 Fixture Lane',null,'Richmond','VA','23220','US',${quote(zone)},${key()})`);
  const { unitId } = setup<{ unitId: string }>(`create_unit(${org},${quote(propertyId)},null,'Successor Suite','Fixture unit',1,1,700,${key()})`);
  const unit = quote(unitId);
  const dates = sql<{ today: string; currentStart: string; currentEnd: string; futureStart: string; futureEnd: string; afterFuture: string }>(
    `select jsonb_build_object('today',d,'currentStart',d-12,'currentEnd',d+7,'futureStart',d+15,'futureEnd',d+45,'afterFuture',d+46)
      from (select (now() at time zone ${quote(zone)})::date d) fixture_day;`,
  );

  async function storeClean(type: string, title: string, filename: string, mime: string, bytes: Buffer) {
    const digest = createHash("sha256").update(bytes).digest("hex");
    const grant = setup<{ grantId: string; storageBucket: string; storagePath: string }>(`create_document_upload_grant(
      ${org},'unit',${unit},${quote(type)},${quote(title)},${quote(filename)},${quote(mime)},${bytes.length},${key()})`);
    expect((await admin.storage.from(grant.storageBucket).upload(grant.storagePath, bytes, { contentType: mime })).error).toBeNull();
    const file = service<{ versionId: string; documentId: string }>(`finalize_document(${quote(owner.id)},${quote(grant.grantId)},${quote(digest)},${key()})`);
    const run = `future-listing-scan-${randomUUID()}`;
    const job = sql<string>(`update private.document_scan_jobs set status='scanning',attempts=attempts+1,
      claimed_at=now(),worker_run_id=${quote(run)} where organization_id=${org} and document_version_id=${quote(file.versionId)}
      and status='queued' returning to_json(id);`);
    if (!job) throw new Error("The synthetic file scan job was unavailable on the disposable stack.");
    service(`complete_document_scan_attempt(${quote(job)},${quote(run)},'clean',${quote(digest)},'connected_fixture',${key()})`);
    return { ...file, title, digest };
  }

  const photo = await storeClean("rental_listing_photo", "Synthetic successor listing photo", "listing.png", "image/png", png);
  const title = `Synthetic successor listing ${nonce}`;
  const details = { title, summary: "Synthetic future availability qualification.", rentAmountMinor: 120000,
    availableOn: dates.futureEnd, visibility: "unlisted", photos: [{ documentVersionId: photo.versionId, altText: "Fixture photo" }] };
  const listing = setup<{ listingId: string; publicId: string; version: number }>(`save_rental_listing(
    ${org},${unit},0,${quote(JSON.stringify(details))}::jsonb,${key()})`);
  expect(setup(`set_rental_listing_status(${org},${quote(listing.listingId)},${listing.version},'published',${key()})`))
    .toMatchObject({ status: "published", publicId: listing.publicId });

  async function episode(name: string, start: string, end: string) {
    const title = `Reviewed ${name.toLowerCase()} synthetic lease`;
    const pdf = await storeClean("signed_lease", title, `${name.toLowerCase()}-lease.pdf`, "application/pdf", syntheticPdf(title));
    return { name, start, end, household: `${name} synthetic household`, email: `future-${name.toLowerCase()}-${nonce}@example.invalid`, pdf };
  }
  const current = await episode("Current", dates.currentStart, dates.currentEnd);
  const successor = await episode("Successor", dates.futureStart, dates.futureEnd);

  function readListing() {
    return sql<ListingSnapshot>(`select jsonb_build_object('status',l.status,'publicId',l.public_id,'availableOn',l.available_on,
      'version',l.version,'photoVersion',p.document_version_id,'reservationPauses',(
        select coalesce(jsonb_agg(jsonb_build_object('tenancyId',a.after_data->'tenancyId','version',a.after_data->'version')
          order by a.occurred_at),'[]') from audit.audit_events a where a.organization_id=l.organization_id and a.resource_id=l.id
          and a.action_code='rental_listing.status_changed' and a.after_data->>'reason'='tenancy_availability_changed'))
      from public.rental_listings l join public.rental_listing_photos p on p.organization_id=l.organization_id and p.listing_id=l.id
      where l.organization_id=${org} and l.id=${quote(listing.listingId)} and p.sort_order=0;`);
  }

  function readTenancies() {
    return sql<object[]>(`select coalesce(jsonb_agg(jsonb_build_object('tenancyId',t.id,'status',t.status,'household',t.household_id,
      'receivable',t.receivable_account_id,'lease',l.id,'termStart',l.start_date,'termEnd',l.end_date,'version',l.signed_document_version_id,
      'possessionStart',t.possession_start,'possessionEnd',t.possession_end,'schedule',s.id,'scheduleStart',s.starts_on,
      'scheduleState',s.status,'handedOverOn',m.handed_over_on,'returnedOn',c.returned_on) order by t.possession_start),'[]')
      from public.tenancies t join public.leases l on l.organization_id=t.organization_id and l.id=t.lease_id
      join public.charge_schedules s on s.organization_id=t.organization_id and s.tenancy_id=t.id
      left join private.tenancy_move_in m on m.organization_id=t.organization_id and m.tenancy_id=t.id
      left join private.tenancy_closeouts c on c.organization_id=t.organization_id and c.tenancy_id=t.id
      where t.organization_id=${org} and t.property_id=${quote(propertyId)} and t.unit_id=${unit};`);
  }

  return { postgres, organizationId, propertyId, unitId, owner, dates, listing: { ...listing, title },
    photo, current, successor, readListing, readTenancies };
}

export type FutureListingEpisode = Awaited<ReturnType<typeof prepareFutureListingReservation>>["current"];
