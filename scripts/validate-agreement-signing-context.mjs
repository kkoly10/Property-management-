import { createHash, randomUUID } from "node:crypto";

const disclosure = "esign_consent@1.0.0#260463bcf84a7827";

/**
 * 20261218200000: a rental agreement signature records where it came from (IP address and browser),
 * and the executed signature record carries both per signer, so the signing certificate can show the
 * "from where" the e-sign disclosure promises. Runs after that migration is applied.
 */
export async function validateAgreementSigningContext(db, { assert, expectDatabaseError }) {
  const [owner, renter, documentId, versionId, firstAgreement, secondAgreement] = Array.from({ length: 6 }, () => randomUUID());
  const sourceHash = "c".repeat(64);
  const rpc = async (sql, values = []) => (await db.query("select public." + sql + " as result", values)).rows[0].result;
  const auth = async (id, level = "aal1") => {
    await db.exec("reset role; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal',$2,false),set_config('request.jwt.claims','',false)", [id, level]);
  };
  const service = () => db.exec("reset role; set role service_role");

  await db.exec("reset role");
  await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'context-owner@agreement.example',now()),($2,'context-renter@agreement.example',now())", [owner, renter]);
  await service();
  const { organizationId } = await rpc(
    "create_organization_as_actor($1,'Signing Context Fixture','signing-context-fixture','self_managing','US','en-US','America/New_York','operator_terms@0.1.0-draft+privacy_notice@0.1.0-draft#0123456789abcdef',$2)",
    [owner, randomUUID()]);
  await auth(owner, "aal2");
  const rental = await rpc("create_homeowner_rental($1,$2::jsonb,$3)", [organizationId, JSON.stringify({
    property: { kind: "new", accountingBookId: null, legalName: "Context Landlord", entityType: "individual",
      name: "Context Home", addressLine1: "11 Test Road", addressLine2: "", locality: "Richmond",
      subdivisionCode: "VA", postalCode: "23220", countryCode: "US", timeZone: "America/New_York" },
    space: { name: "Suite", type: "basement", bedrooms: 1, bathrooms: 1, entrance: "private",
      kitchen: "private", bathroom: "private", laundry: "shared", utilitiesNotes: "", parkingNotes: "" },
  }), randomUUID()]);
  await db.exec("reset role");
  await db.query("insert into public.documents(id,organization_id,property_id,unit_id,document_type,title,source,status,operator_supplied_unverified,created_by) values($1,$2,$3,$4,'rental_agreement_source','Context agreement','operator_supplied','active',true,$5)",
    [documentId, organizationId, rental.propertyId, rental.unitId, owner]);
  await db.query("insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,storage_path,mime_type,size_bytes,sha256_hex,original_filename,uploaded_by,upload_status) values($1,$2,$3,1,'private-documents',$4,'application/pdf',100,$5,'source.pdf',$6,'clean')",
    [versionId, organizationId, documentId, "organizations/" + organizationId + "/unit/" + rental.unitId + "/" + versionId + "/source.pdf", sourceHash, owner]);

  await auth(owner, "aal2");
  for (const id of [firstAgreement, secondAgreement]) {
    assert((await rpc("issue_rental_agreement($1,$2,$3,$4,$5,$6,true)", [organizationId, id, rental.unitId, versionId, ["context-renter@agreement.example"], 14])).status === "open",
      "The signing-context fixture agreement was not issued.");
  }

  await service();
  const sign = (id, actor, name, ip, agent) => rpc("sign_rental_agreement($1,$2,$3,$4,$5,$6,true,true,$7,$8)",
    [actor, id, versionId, sourceHash, name, disclosure, ip, agent]);
  assert((await sign(firstAgreement, owner, "Context Landlord", "198.51.100.20", "LandlordBrowser/2.0")).status === "open",
    "The landlord's signature executed a two-party agreement.");
  const longAgent = "R".repeat(1500);
  assert((await sign(firstAgreement, renter, "Context Renter", "not-an-ip", longAgent)).status === "executed",
    "The renter's signature did not execute the agreement.");
  const replay = await sign(firstAgreement, renter, "Context Renter", "203.0.113.99", "AnotherBrowser");
  assert(replay.replayed === true, "A retry of the same signature from another network did not replay.");

  await db.exec("reset role");
  const rows = (await db.query("select user_id,host(ip_address) as ip,user_agent from private.rental_agreement_signatures where agreement_id=$1", [firstAgreement])).rows;
  const landlordRow = rows.find((row) => row.user_id === owner);
  const renterRow = rows.find((row) => row.user_id === renter);
  assert(landlordRow?.ip === "198.51.100.20" && landlordRow.user_agent === "LandlordBrowser/2.0",
    "The landlord's IP address and browser were not recorded.");
  assert(renterRow?.ip === null && renterRow.user_agent === "R".repeat(1000),
    "An unreadable IP was not left unrecorded, the browser was not capped at 1000 characters, or a replay overwrote either.");

  await auth(renter);
  const artifacts = await rpc("get_rental_agreement_artifacts($1,$2)", [firstAgreement, null]);
  const evidence = JSON.parse(artifacts.evidenceText);
  const recorded = (id) => evidence.signatures.find((signature) => signature.capacity === (id === owner ? "landlord" : "lessee"));
  assert(evidence.schemaVersion === 2 && recorded(owner).ipAddress === "198.51.100.20" && recorded(owner).userAgent === "LandlordBrowser/2.0"
    && recorded(renter).ipAddress === null && recorded(renter).userAgent.length === 1000
    && createHash("sha256").update(artifacts.evidenceText).digest("hex") === artifacts.evidenceSha256,
  "The sealed signature record does not carry each signer's IP address and browser, or its fingerprint does not match.");

  // A caller still sending the eight original arguments (the app during a deploy) signs, with nothing recorded.
  await service();
  assert((await rpc("sign_rental_agreement($1,$2,$3,$4,'Context Landlord',$5,true,true)", [owner, secondAgreement, versionId, sourceHash, disclosure])).status === "open",
    "The eight-argument signing call stopped working.");
  await db.exec("reset role");
  const legacy = (await db.query("select ip_address,user_agent from private.rental_agreement_signatures where agreement_id=$1", [secondAgreement])).rows[0];
  assert(legacy.ip_address === null && legacy.user_agent === null, "An eight-argument signature recorded a location it was never given.");

  const grants = (await db.query(`select
      to_regprocedure('public.sign_rental_agreement(uuid,uuid,uuid,text,text,text,boolean,boolean)') is null as old_gone,
      has_function_privilege('service_role','public.sign_rental_agreement(uuid,uuid,uuid,text,text,text,boolean,boolean,text,text)','execute') as service,
      has_function_privilege('authenticated','public.sign_rental_agreement(uuid,uuid,uuid,text,text,text,boolean,boolean,text,text)','execute') as browser,
      has_function_privilege('anon','public.sign_rental_agreement(uuid,uuid,uuid,text,text,text,boolean,boolean,text,text)','execute') as anon`)).rows[0];
  assert(grants.old_gone && grants.service && !grants.browser && !grants.anon,
    "Only the server may call the signing command, and only the new signature may exist: " + JSON.stringify(grants));
  await auth(renter);
  await expectDatabaseError(() => sign(secondAgreement, renter, "Context Renter", "198.51.100.1", "x"), "permission denied");
  // 20261218210000: each renter on a standalone agreement is emailed when it is issued (never the landlord),
  // once, and the worker would send only while that renter still has something to sign.
  await db.exec("reset role");
  const jobs = (await db.query(`select recipient_user_id,payload->>'agreementId' as agreement,idempotency_key,template_code
    from private.notification_jobs where payload->>'agreementId' = any($1::text[]) and template_code='rental_agreement_co_lessee_requested'`,
    [[firstAgreement, secondAgreement]])).rows;
  assert(jobs.length === 2 && jobs.every((job) => job.recipient_user_id === renter)
    && new Set(jobs.map((job) => job.agreement)).size === 2
    && jobs.every((job) => job.idempotency_key === `rental-agreement-co-lessee:${job.agreement}:${renter}`),
  "Each standalone agreement did not queue exactly one signing email to its renter: " + JSON.stringify(jobs));
  const allowed = async (agreement) => (await db.query("select private.rental_co_lessee_notice_allowed($1,'rental_agreement_co_lessee_requested',$2::jsonb,$3) as ok",
    [organizationId, JSON.stringify({ agreementId: agreement }), renter])).rows[0].ok;
  assert(await allowed(secondAgreement) && !await allowed(firstAgreement),
    "The worker would not send the signing email for an open agreement, or would still send it after the renter signed.");
  await auth(owner, "aal2");
  assert((await rpc("issue_rental_agreement($1,$2,$3,$4,$5,$6,true)", [organizationId, secondAgreement, rental.unitId, versionId, ["context-renter@agreement.example"], 14])).replayed,
    "Reissuing the same agreement did not replay.");
  await db.exec("reset role");
  assert((await db.query("select count(*)::int as n from private.notification_jobs where payload->>'agreementId'=$1 and template_code='rental_agreement_co_lessee_requested'", [secondAgreement])).rows[0].n === 1,
    "A replayed issue queued a second signing email.");
  // 20261218220000: tenancy setup starts from the signed renters (name as signed, address signed from),
  // for the property's managers only, and only once the agreement is executed.
  await auth(owner);
  const lessees = await rpc("get_rental_agreement_lessees($1,$2)", [organizationId, firstAgreement]);
  assert(JSON.stringify(lessees.lessees) === JSON.stringify([{ name: "Context Renter", email: "context-renter@agreement.example" }])
    && lessees.sourceVersionId === versionId && lessees.unitId === rental.unitId && lessees.status === "executed",
  "Tenancy setup cannot start from the executed agreement's signed renters: " + JSON.stringify(lessees));
  assert((await rpc("get_rental_agreement_lessees($1,$2)", [organizationId, secondAgreement])).lessees.length === 0,
    "An agreement still awaiting signatures named its renters for tenancy setup.");
  await auth(renter);
  // A renter is not a member of the landlord's workspace, so the workspace gate refuses before the agreement is read.
  await expectDatabaseError(() => rpc("get_rental_agreement_lessees($1,$2)", [organizationId, firstAgreement]), "ORGANIZATION_SCOPE_DENIED");
  await expectDatabaseError(() => rpc("get_rental_agreement_lessees($1,$2)", [null, firstAgreement]), "AGREEMENT_FORBIDDEN");
  await db.exec("reset role; set role anon");
  await expectDatabaseError(() => rpc("get_rental_agreement_lessees($1,$2)", [organizationId, firstAgreement]), "permission denied");
  await db.exec("reset role");
  return { recordedSignatures: 2, legacySignatures: 1, signingEmails: jobs.length, signedRenterReads: 1, renterReadRefusals: 3 };
}
