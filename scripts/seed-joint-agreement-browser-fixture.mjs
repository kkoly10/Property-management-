import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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

function inspect(agreementId) {
  assert.match(agreementId, /^[0-9a-f-]{36}$/);
  return JSON.parse(run(`select jsonb_build_object(
    'status',a.status,'sourceVersionId',a.source_version_id,'sourceSha256',a.source_sha256,
    'signatures',(select count(*) from private.rental_agreement_signatures sg where sg.agreement_id=a.id),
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

const [command, id] = process.argv.slice(2);
if (command !== "seed" && command !== "inspect") throw new Error("Choose seed or inspect for the local joint agreement fixture.");
process.stdout.write(JSON.stringify(command === "seed" ? await seed() : inspect(id)) + "\n");
