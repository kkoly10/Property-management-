import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";
import { validateFirstTimeAgreementSigning } from "./validate-first-time-agreement-signing.mjs";

const apiUrl = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
const databaseUrl = new URL(process.env.CRECY_JOINT_AGREEMENT_DB_URL ?? "postgresql://invalid.local/test");
const secret = process.env.SUPABASE_SECRET_KEY;
if (apiUrl.protocol !== "http:" || apiUrl.hostname !== "127.0.0.1" || !apiUrl.port || apiUrl.pathname !== "/"
  || apiUrl.username || apiUrl.password || apiUrl.search || apiUrl.hash || apiUrl.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN
  || databaseUrl.protocol !== "postgresql:" || databaseUrl.hostname !== "127.0.0.1" || !databaseUrl.port
  || databaseUrl.pathname !== "/postgres" || databaseUrl.search || databaseUrl.hash || !secret) {
  throw new Error("Joint agreement fixtures require disposable loopback Auth, Storage and PostgreSQL.");
}

const postgres = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const pgEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PG")));
const quoted = (value) => value === null ? "null" : ["boolean", "number"].includes(typeof value) ? String(value)
  : "'" + (typeof value === "string" ? value : JSON.stringify(value)).replaceAll("'", "''") + "'";

function run(sql) {
  try {
    return execFileSync(postgres, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", databaseUrl.href, "-f", "-"], {
      encoding: "utf8", env: pgEnv, input: sql, timeout: 15000, stdio: ["pipe", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    throw new Error(typeof error.stderr === "string" ? error.stderr.trim() : "Disposable PostgreSQL command failed.");
  }
}

function nativeFixtureAdapter() {
  let role = null;
  let jwt = "";
  return {
    async exec(command) {
      const parsed = /^reset role(?:; set role (authenticated|service_role|anon))?$/.exec(command);
      if (!parsed) throw new Error("Unexpected write in joint browser fixture setup.");
      role = parsed[1] ?? null;
      jwt = "";
    },
    async query(query, values = []) {
      if (query.startsWith("select set_config('request.jwt.claim.sub',")) {
        jwt = `set request.jwt.claims=${quoted({ sub: values[0], aal: values[1], role })};`;
        return { rows: [] };
      }
      const sql = query.trim().replace(/;$/, "").replace(/\$(\d+)/g, (_, index) => quoted(values[Number(index) - 1]));
      const select = /^(select|with)\b/i.test(sql) || /^(insert|update|delete)\b[\s\S]*\breturning\b/i.test(sql);
      const statement = select
        ? `with fixture_rows as (${sql}) select coalesce(json_agg(fixture_rows),'[]'::json)::text from fixture_rows;`
        : sql + ";";
      const result = run((role ? "set role " + role + ";" : "") + jwt + statement);
      return { rows: select ? JSON.parse(result) : [] };
    },
  };
}

async function seed() {
  assert.match(run("show server_version;"), /^17\./, "Use the native PostgreSQL 17 qualification stack.");
  const bytes = Buffer.from("%PDF-1.4\nSynthetic joint renter agreement for local qualification\n%%EOF\n");
  const seed = await validateFirstTimeAgreementSigning(nativeFixtureAdapter(), {
    assert, expectDatabaseError: (execute, code) => assert.rejects(execute, new RegExp(code)),
    professional: true, jointFirstTime: true, jointBrowserSourceSha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const admin = createClient(apiUrl.origin, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  const stored = await admin.storage.from("private-documents").upload(seed.sourcePath, bytes, { contentType: "application/pdf" });
  assert.equal(stored.error, null, "The synthetic approved bytes could not be stored in the local bucket.");
  return seed;
}

async function seedReview(jointFirstTime = false) {
  assert.match(run("show server_version;"), /^17\./, "Use the native PostgreSQL 17 qualification stack.");
  const encoded = JSON.parse(readFileSync(0, "utf8"));
  assert.ok(Array.isArray(encoded) && encoded.length === 2
    && encoded.every((file) => typeof file === "string" && /^[A-Za-z0-9+/=]{50,4096}$/.test(file)));
  const files = encoded.map((file) => Buffer.from(file, "base64"));
  assert.ok(files.every((file) => file.toString("ascii", 0, 5) === "%PDF-"));
  const [sourceSha256, alternateSha256] = files.map((file) => createHash("sha256").update(file).digest("hex"));
  assert.notEqual(sourceSha256, alternateSha256);

  const admin = createClient(apiUrl.origin, secret, { auth: { persistSession: false, autoRefreshToken: false } });
  const password = `local-application-review-${randomUUID()}`;
  async function identity(label) {
    const email = `application-review-${label}-${randomUUID()}@example.invalid`;
    const result = await admin.auth.admin.createUser({ email, password, email_confirm: true });
    assert.ok(!result.error && result.data.user?.email_confirmed_at, `Could not seed the confirmed local ${label}.`);
    return { email, id: result.data.user.id };
  }
  const owner = await identity("owner");
  const unrelated = await identity("unrelated");
  const review = await validateFirstTimeAgreementSigning(nativeFixtureAdapter(), {
    assert, expectDatabaseError: (execute, code) => assert.rejects(execute, new RegExp(code)), professional: true, jointFirstTime,
    applicationPdfReview: { ownerId: owner.id, sourceSha256, alternateSha256,
      sourceSizeBytes: files[0].length, alternateSizeBytes: files[1].length },
  });
  for (const [index, source] of review.sources.entries()) {
    const result = await admin.storage.from("private-documents").upload(source.sourcePath, files[index], { contentType: "application/pdf" });
    assert.equal(result.error, null, "The exact review PDF could not be stored in the local bucket.");
  }
  return { ...review, sources: review.sources.map(({ documentId, versionId, sha }) => ({ documentId, versionId, sha })),
    ownerEmail: owner.email, unrelatedEmail: unrelated.email, password };
}

function inspect(agreementId) {
  assert.match(agreementId, /^[0-9a-f-]{36}$/);
  return JSON.parse(run(`select jsonb_build_object(
    'status',a.status,'sourceVersionId',a.source_version_id,'sourceSha256',a.source_sha256,
    'closedAt',a.closed_at,'evidenceSha256',a.evidence_sha256,
    'signatures',(select count(*) from private.rental_agreement_signatures sg where sg.agreement_id=a.id),
    'finalSignature',(select jsonb_build_object('actorId',sg.user_id,'signedAt',sg.signed_at,'consentVersion',sg.consent_version)
      from private.rental_agreement_signatures sg where sg.agreement_id=a.id and sg.user_id=a.closed_by),
    'signatureAudits',(select count(*) from audit.audit_events e where e.resource_id=a.id and e.action_code='rental_agreement.signed'),
    'executionAudits',(select count(*) from audit.audit_events e where e.resource_id=a.id and e.action_code='rental_agreement.executed'),
    'pendingClaims',(select count(*) from private.rental_agreement_signer_claims c where c.agreement_id=a.id and c.claimed_by is null),
    'namedAuthAccounts',(select count(*) from auth.users u where exists (
      select 1 from private.rental_agreement_signer_claims c where c.agreement_id=a.id and lower(u.email)=c.expected_email)),
    'verifiedNamedAccounts',(select count(*) from auth.users u where u.email_confirmed_at is not null and exists (
      select 1 from private.rental_agreement_signer_claims c where c.agreement_id=a.id and lower(u.email)=c.expected_email)),
    'exactVerifiedClaims',(select count(*) from private.rental_agreement_signer_claims c
      join auth.users u on u.id=c.claimed_by and lower(u.email)=c.expected_email and u.email_confirmed_at is not null
      join private.rental_agreement_signers s on s.agreement_id=c.agreement_id and s.user_id=u.id
        and s.capacity='lessee' and s.email_at_issue=c.expected_email
      where c.agreement_id=a.id),
    'distinctClaimants',(select count(distinct c.claimed_by) from private.rental_agreement_signer_claims c where c.agreement_id=a.id),
    'approvedTermsSha256',a.evidence->>'approvedTermsSha256',
    'executionEvents',(select count(*) from private.outbox_events e where e.aggregate_id=a.id and e.event_type='rental_agreement.executed'),
    'residentRelationships',(select count(*) from public.user_relationships r where r.organization_id=a.organization_id)
  ) from private.rental_agreements a where a.id=${quoted(agreementId)};`));
}

function inspectReview(applicationId) {
  assert.match(applicationId, /^[0-9a-f-]{36}$/);
  return JSON.parse(run(`select jsonb_build_object(
    'status',a.status,'applicationVersion',a.version,'setupId',s.id,'setupRevision',s.revision,
    'agreements',(select count(*) from private.rental_agreements r where r.organization_id=a.organization_id),
    'signingJobs',(select count(*) from private.notification_jobs j where j.organization_id=a.organization_id and j.template_code like 'rental_agreement_%'),
    'deliveries',(select count(*) from private.notification_deliveries)
  ) from public.rental_applications a join private.homeowner_lease_setups s on s.organization_id=a.organization_id
    and s.source_rental_application_id=a.id where a.id=${quoted(applicationId)};`));
}

function expireReview(agreementId) {
  assert.match(agreementId, /^[0-9a-f-]{36}$/);
  return JSON.parse(run(`begin;
    with expiring as (
      update private.rental_agreements a set expires_at=clock_timestamp()+interval '250 milliseconds'
      from private.rental_agreement_application_links l join public.organizations o on o.id=l.organization_id
      where a.id=${quoted(agreementId)} and l.agreement_id=a.id and a.organization_id=o.id
        and o.slug like 'application-pdf-%-signing-fixture' and a.status='open' and a.expires_at>now()
        and (select count(*) from private.rental_agreement_signatures s where s.agreement_id=a.id)=1
      returning a.id,a.expires_at
    ), slots as (
      update private.rental_agreement_signer_claims c set expires_at=e.expires_at
      from expiring e where c.agreement_id=e.id and c.claimed_by is null returning c.id
    )
    select to_json(count(*)) from slots;
    select pg_sleep(0.3);
    commit;`));
}

function inspectReissue(agreementId) {
  assert.match(agreementId, /^[0-9a-f-]{36}$/);
  const evidence = JSON.parse(run(`select jsonb_build_object(
    'status',case when a.status='open' and a.expires_at<=now() then 'expired' else a.status::text end,
    'setupId',l.setup_id,'setupRevision',l.approved_setup_revision,'applicationId',l.application_id,
    'sourceVersionId',a.source_version_id,'sourceSha256',a.source_sha256,'evidenceSha256',a.evidence_sha256,
    'signatures',(select coalesce(jsonb_agg(jsonb_build_object(
      'actor',s.user_id,'signedAt',s.signed_at,'consentVersion',s.consent_version) order by s.user_id),'[]'::jsonb)
      from private.rental_agreement_signatures s where s.agreement_id=a.id),
    'invitations',(select jsonb_agg(jsonb_build_object('slotId',c.id,'jobId',n.id,'status',n.status,'claimedBy',c.claimed_by,
      'recipientDigest',encode(sha256(convert_to(c.expected_email,'UTF8')),'hex'),
      'credentialDigest',encode(sha256(convert_to(c.token_hash,'UTF8')),'hex')) order by c.is_primary desc)
      from private.rental_agreement_signer_claims c join private.notification_jobs n on n.id=c.notification_job_id
      where c.agreement_id=a.id),
    'issueAudits',(select count(*) from audit.audit_events e where e.resource_id=a.id and e.action_code='rental_agreement.issued'),
    'issueEvents',(select count(*) from private.outbox_events e where e.aggregate_id=a.id and e.event_type='rental_agreement.issued'),
    'filings',(select count(*) from private.rental_agreement_filings f where f.agreement_id=a.id),
    'tenancies',(select count(*) from public.tenancies t where t.organization_id=a.organization_id),
    'deliveries',(select count(*) from private.notification_deliveries))
    from private.rental_agreements a join private.rental_agreement_application_links l on l.agreement_id=a.id
    join public.organizations o on o.id=a.organization_id and o.slug like 'application-pdf-%-signing-fixture'
    where a.id=${quoted(agreementId)};`));
  if (evidence.status !== "expired") return evidence;
  const hashes = JSON.parse(run(`select jsonb_agg(token_hash order by is_primary desc)
    from private.rental_agreement_signer_claims where agreement_id=${quoted(agreementId)};`));
  const expiredClaimDenials = hashes.map((hash) => run(`set role service_role;
    select public.begin_rental_application_signer_access(${quoted(hash)},false) is null;`) === "t");
  return { ...evidence, expiredClaimDenials };
}

const [command, id] = process.argv.slice(2);
const fixtures = {
  seed, inspect, "seed-review": () => seedReview(), "seed-joint-review": () => seedReview(true),
  "inspect-review": inspectReview, "expire-review": expireReview, "inspect-reissue": inspectReissue,
};
if (!Object.hasOwn(fixtures, command)) throw new Error("Unknown local agreement fixture command.");
process.stdout.write(JSON.stringify(await fixtures[command](id)) + "\n");
