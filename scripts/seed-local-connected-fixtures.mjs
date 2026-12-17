import { createHash, randomBytes, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createClient } from "@supabase/supabase-js";

const [statusFile, environmentFile] = process.argv.slice(2);
if (!statusFile || !environmentFile) {
  throw new Error("Use: node scripts/seed-local-connected-fixtures.mjs <local Supabase status.json> <new fixture.env>");
}
if (existsSync(environmentFile)) throw new Error("Choose a new fixture environment file for each run.");
const status = JSON.parse(readFileSync(statusFile, "utf8"));
const connection = status.env ?? status;
const api = new URL(connection.API_URL);
const database = new URL(connection.DB_URL);
if (api.protocol !== "http:" || api.hostname !== "127.0.0.1" || !api.port || api.pathname !== "/"
  || api.username || api.password || api.search || api.hash
  || database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || !database.port
  || database.pathname !== "/postgres" || database.search || database.hash) {
  throw new Error("Strict fixtures require a disposable loopback Supabase API and PostgreSQL database.");
}

const publicKey = connection.PUBLISHABLE_KEY ?? connection.ANON_KEY;
const secret = connection.SECRET_KEY ?? connection.SERVICE_ROLE_KEY;
if (!publicKey || !secret) throw new Error("Local Supabase status is missing its API keys.");
const admin = createClient(api.origin, secret, { auth: { persistSession: false, autoRefreshToken: false } });
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const pgEnv = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PG")));
const sqlLiteral = (value) => value == null ? "null" : `'${String(value).replaceAll("'", "''")}'`;
const argumentsSql = (values) => values.map(sqlLiteral).join(",");
const run = randomBytes(5).toString("hex");
const key = () => randomUUID();

function sql(statement) {
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database.href, "-f", "-"], {
    env: pgEnv, input: statement, encoding: "utf8", timeout: 30000,
  });
  if (result.status !== 0) throw new Error((result.stderr || result.error?.message || "Local SQL failed").trim());
  return result.stdout.trim();
}

function rpc(role, actor, expression) {
  const identity = actor ? `set local request.jwt.claim.sub=${sqlLiteral(actor)};` : "";
  const value = sql(`begin; set local role ${role}; ${identity}\nselect ${expression};\ncommit;`);
  return JSON.parse(value);
}

async function createActor(kind) {
  const email = `${kind}-${run}@example.invalid`;
  const password = `${randomBytes(24).toString("base64url")}!9Q`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user?.id) throw new Error(`Could not seed ${kind}: ${error?.message ?? "missing user ID"}`);
  return { id: data.user.id, email, password };
}

function workspace(actor, name, slug) {
  const binding = "operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef";
  return rpc("service_role", null, `public.create_organization_as_actor(${argumentsSql([
    actor.id, name, slug, "property_manager", "US", "en-US", "America/New_York", binding, key(),
  ])})`).organizationId;
}

async function uploadDocument(organizationId, actor, parentType, parentId, type, title, file, mime, bytes) {
  const grant = rpc("authenticated", actor.id, `public.create_document_upload_grant(${argumentsSql([
    organizationId, parentType, parentId, type, title, file, mime, bytes.length, key(),
  ])})`);
  const { error } = await admin.storage.from(grant.storageBucket).upload(grant.storagePath, bytes, { contentType: mime });
  if (error) throw new Error(`Storage fixture upload failed: ${error.message}`);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const result = rpc("service_role", null, `public.finalize_document(${argumentsSql([actor.id, grant.grantId, digest, key()])})`);
  const scanRun = `qualification-fixture-${key()}`;
  const queue = rpc("service_role", null, `public.claim_document_scan_jobs(1,${sqlLiteral(scanRun)})`);
  const job = queue.jobs.find((candidate) => candidate.documentVersionId === result.versionId);
  if (!job) throw new Error(`Fixture scan was not claimed for ${title}. Use an isolated empty stack.`);
  // The local qualification rig exercises real upload/finalize/claim/settle with a deterministic
  // result for synthetic bytes. It never certifies a scanner or a mail/payment provider.
  rpc("service_role", null, `public.complete_document_scan_attempt(${argumentsSql([
    job.documentScanJobId, scanRun, "clean", digest, "connected_fixture", key(),
  ])})`);
  return result;
}

if (sql("select to_regclass('public.tenancies_unit_active_unique') is null and to_regprocedure('public.complete_document_scan_attempt(uuid,text,text,text,text,text)') is not null;") !== "t") {
  throw new Error("Apply the current expand and contract migrations to the disposable stack before seeding.");
}
const includeDepositNotices = process.env.E2E_LOCAL_DEPOSIT_NOTICE === "1";
if (includeDepositNotices && sql("select to_regclass('private.inspection_deposit_notices') is not null;") !== "t") {
  throw new Error("Apply the inspection deposit notices migration before seeding the opt-in fixture.");
}

const [operator, onboarding, switcher, resident, owner, support, reviewedWriteOff] = await Promise.all([
  createActor("operator"), createActor("onboarding"), createActor("switcher"), createActor("resident"), createActor("owner"),
  createActor("support"), createActor("write-off-review"),
]);
const mainOrg = workspace(operator, `Strict Operations ${run}`, `strict-operations-${run}`);
const secondName = `Strict Second Harbor ${run}`;
const firstName = `Strict First Harbor ${run}`;
const firstOrg = workspace(switcher, firstName, `strict-first-${run}`);
const secondOrg = workspace(switcher, secondName, `strict-second-${run}`);

const operatorCommands = (actor, orgId) => (fn, ...args) =>
  rpc("authenticated", actor.id, `public.${fn}(${argumentsSql([orgId, ...args])})`);
function createProperty(command, name, address) {
  const entity = command("create_operating_entity_and_book", `${name} LLC`, `${name} entity`, "US", "company", "USD", "Operating book", key());
  return command("create_property", entity.operatingEntityId, entity.accountingBookId, "US_NATIONAL",
    name, "multifamily", address, null, "Richmond", "VA", "23220", "US", "America/New_York", key());
}
const firstSwitchProperty = `E2E First Property ${run}`;
const secondSwitchProperty = `E2E Second Property ${run}`;
createProperty(operatorCommands(switcher, firstOrg), firstSwitchProperty, "101 First Fixture Lane");
const alternateProperty = createProperty(operatorCommands(switcher, secondOrg), secondSwitchProperty, "102 Second Fixture Lane");

const inWorkspace = operatorCommands(operator, mainOrg);
const property = createProperty(inWorkspace, "E2E Harbor Court", "100 Fixture Street");
const propertyId = property.propertyId;
// These scoped test memberships give the same browser actor two valid selections without sending invitations.
sql(`with memberships as (
  insert into public.organization_memberships(organization_id,user_id,role_code,status) values
    (${argumentsSql([mainOrg, reviewedWriteOff.id, "accountant", "active"])}),
    (${argumentsSql([secondOrg, reviewedWriteOff.id, "accountant", "active"])}) returning organization_id,id
) insert into public.membership_property_scopes(organization_id,membership_id,property_id)
select organization_id,id,case when organization_id=${sqlLiteral(mainOrg)} then ${sqlLiteral(propertyId)}::uuid
  else ${sqlLiteral(alternateProperty.propertyId)}::uuid end from memberships;`);
const unitId = inWorkspace("create_unit", propertyId, null, "E2E-101", "Apartment", 2, 1, 950, key()).unitId;
const spareUnitId = inWorkspace("create_unit", propertyId, null, "E2E-102", "Apartment", 1, 1, 800, key()).unitId;
const ownerEntityId = inWorkspace("create_owner_entity", "E2E Property Owner", "company", null, null, key()).ownerEntityId;
inWorkspace("create_ownership_interest", propertyId, ownerEntityId, 1, "2026-07-01", null, key());
sql(`update public.organizations set settings=settings || '{"manual_payment_evidence_threshold_minor":10000000,"work_order_completion_evidence_required":false,"work_order_owner_approval_threshold_minor":10000000}'::jsonb where id=${sqlLiteral(mainOrg)};
insert into public.vendors(organization_id,display_name,created_by) values (${argumentsSql([mainOrg, "E2E Vendor", operator.id])});
insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
values (${argumentsSql([owner.id, mainOrg, "owner_entity", ownerEntityId, "active"])});
insert into private.platform_actors(user_id,platform_role,status,display_name)
values (${argumentsSql([support.id, "support_agent", "active", "E2E support actor"])});`);

const pdf = Buffer.from("%PDF-1.4\nSynthetic local qualification document\n%%EOF\n");
const occupiedAgreement = await uploadDocument(mainOrg, operator, "unit", unitId, "signed_lease", "E2E Existing Lease", "occupied-lease.pdf", "application/pdf", pdf);
const activationAgreement = await uploadDocument(mainOrg, operator, "unit", spareUnitId, "signed_lease", "E2E Activation Lease", "activation-lease.pdf", "application/pdf", pdf);
const notice = await uploadDocument(mainOrg, operator, "property", propertyId, "notice", "E2E Community Notice", "community-notice.pdf", "application/pdf", pdf);
const sourceTitle = `Strict import source ${run}`;
const csv = Buffer.from(
  "Property,Type,Address,City,State,Postal,Country,TZ,Unit,UnitType,Beds,Baths,Sqft,First,Last,Email,Start,Rent,Freq,Currency,Opening\n"
  + `Birch Terrace ${run},multifamily,33 Birch Lane,Richmond,VA,23220,US,America/New_York,101,Apartment,2,1,800,Rowan,Birch,import-${run}@example.invalid,2026-08-01,150000,monthly,USD,10000\n`,
);
await uploadDocument(mainOrg, operator, "organization", mainOrg, "import_source", sourceTitle, "portfolio.csv", "text/csv", csv);

const household = { displayName: "E2E Resident", members: [{
  firstName: "E2E", lastName: "Resident", email: resident.email, primaryContact: true, financiallyResponsible: true,
}] };
const lease = {
  source: "operator_supplied", externalReference: `STRICT-${run}`, startDate: "2026-08-01", endDate: "2028-08-01",
  rentAmountMinor: 150000, currencyCode: "USD", rentFrequency: "monthly", signedDocumentId: occupiedAgreement.documentId,
};
const tenancy = inWorkspace("activate_existing_lease", propertyId, unitId, JSON.stringify(household),
  JSON.stringify(lease), 0, "2026-08-20", key());
const residentPersonId = sql(`select person_id from public.household_members where household_id=${sqlLiteral(tenancy.householdId)} and is_primary_contact;`);
if (!residentPersonId) throw new Error("Fixture activation did not create the resident.");
sql(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
values (${argumentsSql([resident.id, mainOrg, "resident_person", residentPersonId, "active"])});`);

const chargeFor = (date) => rpc("service_role", null, `public.generate_recurring_charges(${sqlLiteral(date)},array[${sqlLiteral(tenancy.chargeScheduleId)}]::uuid[],${sqlLiteral(key())})`).chargeIds[0];
const august = chargeFor("2026-08-20");
chargeFor("2026-09-20");
const payment = rpc("authenticated", operator.id,
  `public.record_manual_payment(${argumentsSql([mainOrg, tenancy.tenancyId, "check", 25000, "USD"])},now(),${argumentsSql([
    "Synthetic initial payment for correction", null, JSON.stringify([{ chargeId: august, amountMinor: 25000 }]), "STRICT-CHECK", key(),
  ])})`);
const conversationId = sql(`select id from public.conversations where tenancy_id=${sqlLiteral(tenancy.tenancyId)} and conversation_type='operator_resident';`);
if (!conversationId || !payment.paymentId || !notice.versionId) throw new Error("A required connected fixture is missing.");

async function seedDepositNotices() {
  const [recipient, coResident] = await Promise.all([createActor("deposit-recipient"), createActor("deposit-coresident")]);
  const depositUnit = inWorkspace("create_unit", propertyId, null, "E2E-DEPOSIT", "Apartment", 2, 1, 950, key()).unitId;
  const agreement = await uploadDocument(mainOrg, operator, "unit", depositUnit, "signed_lease",
    "E2E Deposit Lease", "deposit-lease.pdf", "application/pdf", pdf);
  const internalPrefix = `E2E-DEPOSIT-PRIVATE-${run}`;
  const evidenceTitle = `${internalPrefix}-EVIDENCE`;
  const evidence = await uploadDocument(mainOrg, operator, "property", propertyId, "deposit_evidence",
    evidenceTitle, "deposit-evidence.pdf", "application/pdf", pdf);
  const people = [
    { firstName: "Casey", lastName: "Deposit", email: recipient.email, primaryContact: true, financiallyResponsible: true },
    { firstName: "Avery", lastName: "Deposit", email: coResident.email, primaryContact: false, financiallyResponsible: true },
  ];
  const depositTenancy = inWorkspace("activate_existing_lease", propertyId, depositUnit,
    JSON.stringify({ displayName: "E2E Deposit Household", members: people }),
    JSON.stringify({ ...lease, externalReference: `DEPOSIT-${run}`, signedDocumentId: agreement.documentId }), 0, "2026-08-20", key());
  for (const actor of [recipient, coResident]) {
    const personId = sql(`select p.id from public.household_members m
      join public.people p on p.organization_id=m.organization_id and p.id=m.person_id
      where m.household_id=${sqlLiteral(depositTenancy.householdId)} and p.email=${sqlLiteral(actor.email)};`);
    if (!personId) throw new Error("Deposit tenancy activation did not create both fixture residents.");
    sql(`insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
      values (${argumentsSql([actor.id, mainOrg, "resident_person", personId, "active"])});`);
  }

  const effectiveOn = sql("select (now() at time zone 'America/New_York')::date;");
  const recordDeposit = (version, entry) => inWorkspace("record_tenancy_deposit_entry",
    depositTenancy.tenancyId, version, key(), JSON.stringify({ effectiveOn, ...entry }));
  recordDeposit(0, { kind: "obligation", amountMinor: 10000 });
  const receipt = recordDeposit(1, { kind: "receipt", amountMinor: 10000, confirmed: true,
    reference: `${internalPrefix}-RECEIPT`, custodian: `${internalPrefix}-CUSTODIAN` });
  const deduction = recordDeposit(2, { kind: "deduction", amountMinor: 2500, confirmed: true,
    targetId: receipt.entryId, evidenceVersionId: evidence.versionId, reference: `${internalPrefix}-DEDUCTION`,
    detail: `${internalPrefix}-DETAIL`, noticeReference: `${internalPrefix}-NOTICE`, approvalReference: `${internalPrefix}-APPROVAL` });

  return {
    E2E_LOCAL_DEPOSIT_NOTICE: "1",
    E2E_DEPOSIT_TENANCY_ID: depositTenancy.tenancyId,
    E2E_DEPOSIT_RECIPIENT_EMAIL: recipient.email,
    E2E_DEPOSIT_RECIPIENT_PASSWORD: recipient.password,
    E2E_DEPOSIT_CORESIDENT_EMAIL: coResident.email,
    E2E_DEPOSIT_CORESIDENT_PASSWORD: coResident.password,
    E2E_DEPOSIT_EFFECTIVE_ON: effectiveOn,
    E2E_DEPOSIT_EVIDENCE_VERSION_ID: evidence.versionId,
    E2E_DEPOSIT_DEDUCTION_ID: deduction.entryId,
    E2E_DEPOSIT_INTERNAL_PREFIX: internalPrefix,
  };
}

const env = {
  NEXT_PUBLIC_SUPABASE_URL: api.origin,
  CRECY_E2E_SUPABASE_ORIGIN: api.origin,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: publicKey,
  SUPABASE_SECRET_KEY: secret,
  NEXT_PUBLIC_SITE_URL: "http://127.0.0.1:3200",
  NEXT_TELEMETRY_DISABLED: "1",
  E2E_EMAIL: operator.email,
  E2E_PASSWORD: operator.password,
  E2E_WRITE_OFF_REVIEW_EMAIL: reviewedWriteOff.email,
  E2E_WRITE_OFF_REVIEW_PASSWORD: reviewedWriteOff.password,
  E2E_WRITE_OFF_REVIEW_ACTOR_ID: reviewedWriteOff.id,
  E2E_WRITE_OFF_REVIEW_ALTERNATE_ORG_ID: secondOrg,
  E2E_WRITE_OFF_REVIEW_DATABASE_URL: database.href,
  E2E_ONBOARDING_EMAIL: onboarding.email,
  E2E_ONBOARDING_PASSWORD: onboarding.password,
  E2E_SWITCH_EMAIL: switcher.email,
  E2E_SWITCH_PASSWORD: switcher.password,
  E2E_FIRST_ORGANIZATION_NAME: firstName,
  E2E_SECOND_ORGANIZATION_NAME: secondName,
  E2E_FIRST_SWITCH_PROPERTY: firstSwitchProperty,
  E2E_SECOND_SWITCH_PROPERTY: secondSwitchProperty,
  E2E_FIRST_SWITCH_ENTITY: `${firstSwitchProperty} entity`,
  E2E_SECOND_SWITCH_ENTITY: `${secondSwitchProperty} entity`,
  E2E_RESIDENT_EMAIL: resident.email,
  E2E_RESIDENT_PASSWORD: resident.password,
  E2E_OWNER_EMAIL: owner.email,
  E2E_OWNER_PASSWORD: owner.password,
  E2E_PLATFORM_EMAIL: support.email,
  E2E_PLATFORM_PASSWORD: support.password,
  E2E_ORG_ID: mainOrg,
  E2E_PROPERTY_ID: propertyId,
  E2E_ACTIVATION_UNIT_ID: spareUnitId,
  E2E_ACTIVATION_DOCUMENT_ID: activationAgreement.documentId,
  E2E_ACTIVATION_DOCUMENT_VERSION_ID: activationAgreement.versionId,
  E2E_DELIVER_VERSION_ID: notice.versionId,
  E2E_RESIDENT_PERSON_ID: residentPersonId,
  E2E_PAYMENT_ID: payment.paymentId,
  E2E_PAYMENT_TENANCY_ID: tenancy.tenancyId,
  E2E_OWNER_ENTITY_ID: ownerEntityId,
  E2E_CONV_ID: conversationId,
  E2E_IMPORT_SOURCE_TITLE: sourceTitle,
  ...(includeDepositNotices ? await seedDepositNotices() : {}),
};
const shellQuote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;
writeFileSync(environmentFile, Object.entries(env).map(([name, value]) => `${name}=${shellQuote(value)}\n`).join(""),
  { flag: "wx", mode: 0o600 });
console.log("Seeded strict connected browser fixtures in local Supabase.");
