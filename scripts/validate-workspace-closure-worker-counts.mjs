import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function validateWorkspaceClosureWorkerCounts(db) {
  const [workspace, other, owner, otherOwner] = Array.from({ length: 4 }, randomUUID);
  const result = async (sql, values) => (await db.query(sql, values)).rows[0].result;
  const actor = async (user, aal = "aal2") => {
    await db.exec("reset role; reset crecy.active_organization_id; set role authenticated");
    await db.query("select set_config('request.jwt.claim.sub',$1,false),set_config('request.jwt.claim.aal',$2,false)", [user, aal]);
  };
  const readiness = (id = workspace) => result("select public.get_organization_closure_readiness($1) as result", [id]);
  const readReview = () => result("select public.get_workspace_closure_review($1) as result", [workspace]);
  const recordReview = (action, prior = null) => result(
    "select public.record_workspace_closure_action($1,$2,$3,$4,$5) as result",
    [workspace, prior?.caseId ?? null, prior?.caseVersion ?? 0, action, randomUUID()],
  );
  const workerCounts = (counts) => ({
    queuedOrClaimedNotifications: counts.queuedOrClaimedNotifications,
    notificationsRequiringReview: counts.notificationsRequiringReview,
    queuedOrClaimedScans: counts.queuedOrClaimedScans,
    scansRequiringReview: counts.scansRequiringReview,
    providerEventsRequiringReview: counts.providerEventsRequiringReview,
  });

  await db.exec("reset role; reset request.jwt.claims; reset crecy.active_organization_id");
  await db.query(`insert into auth.users(id,email,email_confirmed_at) values
    ($1,'closure-worker-owner@example.invalid',now()),($2,'closure-worker-other@example.invalid',now())`, [owner, otherOwner]);
  for (const [org, identity] of [[workspace, owner], [other, otherOwner]]) {
    await db.query(`insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,
      default_time_zone,customer_path,created_by) values($1,'Closure worker fixture',$2,'US','en-US','UTC','property_manager',$3)`,
    [org, `closure-worker-${org}`, identity]);
    await db.query(`insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values($1,$2,'org_owner','active')`, [org, identity]);
  }
  await db.query(`insert into private.notification_jobs(organization_id,template_code,locale,channel,
    recipient_user_id,payload,status,idempotency_key)
    select $1,'closure_worker_fixture','en-US','email',$2,'{"private":"worker-fixture-name"}',s,gen_random_uuid()::text
    from unnest(array['queued','processing','dead_letter','failed','sent','canceled']) s`, [workspace, owner]);
  await db.query(`insert into private.notification_jobs(organization_id,template_code,locale,channel,
    recipient_user_id,payload,status,idempotency_key)
    values($1,'closure_worker_fixture','en-US','email',$2,'{}','queued',gen_random_uuid()::text)`, [other, otherOwner]);

  for (const [org, statuses] of [[workspace, ["queued", "scanning", "dead_letter", "succeeded"]], [other, ["scanning"]]]) {
    for (const status of statuses) {
      const [document, version] = Array.from({ length: 2 }, randomUUID);
      const path = `synthetic/${version}.pdf`;
      await db.query("insert into public.documents(id,organization_id,document_type,title) values($1,$2,'general','Synthetic scan work')",
        [document, org]);
      await db.query(`insert into public.document_versions(id,organization_id,document_id,version_number,storage_bucket,
        storage_path,mime_type,size_bytes,sha256_hex,original_filename) values($1,$2,$3,1,'private-documents',$4,'application/pdf',100,
        repeat('a',64),'synthetic.pdf')`, [version, org, document, path]);
      await db.query(`insert into private.document_scan_jobs(organization_id,document_version_id,storage_bucket,storage_path,
        expected_sha256_hex,status,verdict) values($1,$2,'private-documents',$3,repeat('a',64),$4,
        case when $4='succeeded' then 'clean' end)`, [org, version, path, status]);
    }
  }
  const states = ["received", "processing", "failed", "dead_letter", "processed", "ignored"];
  for (const [org, statuses] of [[workspace, states], [other, ["failed"]], [null, ["received"]]]) {
    for (const status of statuses) {
      const eventId = "evt_" + randomUUID().replaceAll("-", "");
      await db.query(`insert into private.provider_webhook_events(organization_id,provider_code,provider_account_id,
        provider_event_id,event_type,provider_created_at,payload_sha256,livemode,processing_state)
        values($1,'stripe','acct_SyntheticClosure',$2,'payment_intent.succeeded',now(),repeat('c',64),false,$3)`,
      [org, eventId, status]);
    }
  }

  await actor(owner);
  const before = await readiness();
  assert.deepEqual(workerCounts(before.counts), {
    queuedOrClaimedNotifications: 2, notificationsRequiringReview: 2, queuedOrClaimedScans: 2,
    scansRequiringReview: 1, providerEventsRequiringReview: 4,
  });
  assert.doesNotMatch(JSON.stringify(before), /worker-fixture-name|acct_SyntheticClosure|synthetic\.pdf/);
  const requested = await recordReview("request");
  await recordReview("review", requested);
  const retained = (await readReview()).case.reviewedReadiness;
  assert.deepEqual(workerCounts(retained.readiness.counts), workerCounts(before.counts));
  await assert.rejects(() => readiness(other), /ORGANIZATION_SCOPE_DENIED/);
  await actor(owner, "aal1");
  await assert.rejects(() => readiness(), /MFA_REQUIRED/);

  await db.exec("reset role");
  await db.query("update private.notification_jobs set status='canceled' where organization_id=$1", [workspace]);
  await db.query("update private.document_scan_jobs set status='succeeded',verdict='clean' where organization_id=$1", [workspace]);
  await db.query("update private.provider_webhook_events set processing_state='processed' where organization_id=$1", [workspace]);
  await actor(owner);
  assert.ok(Object.values(workerCounts((await readiness()).counts)).every((count) => count === 0));
  assert.deepEqual((await readReview()).case.reviewedReadiness, retained);
  await actor(otherOwner);
  assert.deepEqual(workerCounts((await readiness(other)).counts), {
    queuedOrClaimedNotifications: 1, notificationsRequiringReview: 0, queuedOrClaimedScans: 1,
    scansRequiringReview: 0, providerEventsRequiringReview: 1,
  });
  await db.exec("reset role; reset request.jwt.claim.sub; reset request.jwt.claim.aal; reset crecy.active_organization_id");
  return { exactWorkspace: true, mfa: true, snapshotImmutable: true, unresolvedWorkerStates: true };
}
