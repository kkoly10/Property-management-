import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";
const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  const database = "crecy_privacy_cancellation_holds";
  psql("postgres", `create database ${database}`);
  const migrations = replayCurrentSchema(psql, database);
  const run = (sql) => psql(database, sql, { script: true });
  const [organization, owner, subject, person] = Array.from({ length: 4 }, key);
  run(`insert into auth.users(id,email) values (${owner},'owner@example.invalid'),(${subject},'subject@example.invalid');
    insert into public.organizations(id,display_name,slug,headquarters_country_code,default_locale,default_time_zone,customer_path,created_by)
      values (${organization},'Synthetic privacy workspace',${organization},'US','en-US','UTC','property_manager',${owner});
    insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values (${organization},${owner},'org_owner','active');
    insert into public.people(id,organization_id,first_name,last_name) values (${person},${organization},'Synthetic','Requester');
    insert into public.user_relationships(user_id,organization_id,relationship_type,relationship_id,status)
      values (${subject},${organization},'resident_person',${person},'active');`);

  const authenticate = (actor) => `set role authenticated; set request.jwt.claim.sub=${actor}; set request.jwt.claim.aal='aal2';`;
  const rpc = (actor, call) => JSON.parse(run(`${authenticate(actor)}select public.${call};`));
  const submit = (operation) => quote(rpc(subject, `submit_privacy_request(${organization},'deletion',null,${quote(operation)})`).privacyRequestId);
  const cancel = (id, operation) => `cancel_privacy_request(${id},1,'Requester withdrew the case.',${quote(operation)})`;
  const receipt = (id) => rpc(subject, `get_own_privacy_request_receipt(${id})`);
  const readiness = () => rpc(owner, `get_organization_closure_readiness(${organization})`).counts;
  const jobs = (id) => JSON.parse(run(`select jsonb_object_agg(j.job_type,
    jsonb_build_object('status',j.status,'result',j.result,'completedAt',j.completed_at))
    from private.privacy_request_jobs j where j.privacy_request_id=${id};`));
  const cancellations = (id) => Number(run(`select count(*) from audit.audit_events
    where organization_id=${organization} and resource_id=${id} and action_code='privacy_request.canceled';`));

  function session(name) {
    const client = connect(database);
    let output = "";
    let errors = "";
    let closed = false;
    const ended = once(client, "exit");
    client.stdout.on("data", (chunk) => { output += chunk; });
    client.stderr.on("data", (chunk) => { errors += chunk; });
    client.stdin.on("error", () => {});
    client.on("exit", () => { closed = true; });
    const send = (sql) => client.stdin.write(`${sql}\n`);
    send(`set application_name=${quote(name)};`);
    return {
      send,
      async until(marker) {
        for (let attempt = 0; attempt < 160 && !closed; attempt++) {
          if (output.includes(marker)) return;
          await pause(25);
        }
        if (!output.includes(marker)) throw new Error(`Native privacy session did not reach ${marker}. ${errors}`);
      },
      async close() {
        if (!closed) client.stdin.end("rollback;\n\\q\n");
        await ended;
      },
    };
  }

  async function waitOnCaseLock(name) {
    for (let attempt = 0; attempt < 120; attempt++) {
      if (run(`select exists(select 1 from pg_stat_activity a where a.application_name=${quote(name)}
        and cardinality(pg_blocking_pids(a.pid))>0);`) === "t") return;
      await pause(25);
    }
    assert.fail(`Expected ${name} to wait on the privacy case row.`);
  }

  // Model a retention writer taking the same case-then-job locks. The repository
  // has no live command that places or releases a case hold yet.
  const hold = (id, reference) => `select 1 from public.privacy_requests where id=${id} for update;
    update private.privacy_request_jobs set status='blocked_by_hold',completed_at=null,
      result=jsonb_build_object('fixtureHold',${quote(reference)}) where privacy_request_id=${id} and job_type='delete';`;
  const first = submit("hold-wins-then-cancel");
  const second = submit("cancel-wins-then-hold");
  const processing = submit("processing-requires-retry");
  const holder = session("privacy-hold-wins");
  const requester = session("privacy-cancel-waits");
  try {
    holder.send(`begin;${hold(first, "hold-first")}\n\\echo HOLD_READY`);
    await holder.until("HOLD_READY");
    requester.send(`${authenticate(subject)}select public.${cancel(first, "hold-first-cancel")};\n\\echo CANCEL_FINISHED`);
    await waitOnCaseLock("privacy-cancel-waits");
    holder.send("commit;");
    await requester.until("CANCEL_FINISHED");
  } finally {
    await Promise.all([requester.close(), holder.close()]);
  }
  assert.deepEqual(jobs(first).delete, { status: "blocked_by_hold", result: { fixtureHold: "hold-first" }, completedAt: null });
  assert.equal(jobs(first).discover.status, "canceled");
  assert.equal(receipt(first).status, "canceled");
  assert.deepEqual(rpc(subject, cancel(first, "hold-first-cancel")), { privacyRequestId: first.slice(1, -1), status: "canceled", version: 2 });
  assert.equal(cancellations(first), 1);
  assert.equal(readiness().privacyCasesWithHolds, 1);

  const firstCancel = session("privacy-cancel-wins");
  const laterHold = session("privacy-hold-waits");
  try {
    firstCancel.send(`begin;${authenticate(subject)}select public.${cancel(second, "cancel-before-hold")};\n\\echo CANCEL_READY`);
    await firstCancel.until("CANCEL_READY");
    laterHold.send(`begin;${hold(second, "hold-after-cancel")}commit;\n\\echo HOLD_FINISHED`);
    await waitOnCaseLock("privacy-hold-waits");
    firstCancel.send("commit;");
    await laterHold.until("HOLD_FINISHED");
  } finally {
    await Promise.all([laterHold.close(), firstCancel.close()]);
  }
  assert.equal(receipt(second).status, "canceled");
  assert.deepEqual(jobs(second).delete, { status: "blocked_by_hold", result: { fixtureHold: "hold-after-cancel" }, completedAt: null });
  assert.deepEqual(rpc(subject, cancel(second, "cancel-before-hold")), { privacyRequestId: second.slice(1, -1), status: "canceled", version: 2 });
  assert.equal(readiness().privacyCasesWithHolds, 2);

  run(`update private.privacy_request_jobs set status='processing' where privacy_request_id=${processing} and job_type='delete';`);
  const activeJob = jobs(processing).delete;
  assert.throws(() => rpc(subject, cancel(processing, "processing-cancel")), /PRIVACY_COMMAND_IN_PROGRESS/);
  assert.equal(receipt(processing).status, "operator_action_required");
  assert.equal(cancellations(processing), 0);
  assert.deepEqual(jobs(processing).delete, activeJob);
  run(`update private.privacy_request_jobs set status='failed',completed_at=now(),result='{"fixture":"settled without deletion"}'
    where privacy_request_id=${processing} and job_type='delete';`);
  const settledJob = jobs(processing).delete;
  assert.equal(rpc(subject, cancel(processing, "processing-cancel")).status, "canceled");
  assert.deepEqual(jobs(processing).delete, settledJob);
  assert.equal(cancellations(processing), 1);

  run(`delete from private.idempotency_records where resource_id=${first} and route='CancelPrivacyRequest';
    update public.user_relationships set status='revoked' where user_id=${subject} and organization_id=${organization};
    update public.organizations set status='closed' where id=${organization};`);
  assert.equal(receipt(first).status, "canceled");
  assert.equal(readiness().openPrivacyRequests, 0);
  assert.equal(readiness().privacyCasesWithHolds, 2);
  console.log(JSON.stringify({ postgres, migrations, holdBeforeCancel: true, holdAfterCancel: true,
    processingDenialAndRetry: true, exactCancellationReplay: true, holdsVisibleOnTerminalCases: true, retainedFormerRequesterReceipt: true }));
});
