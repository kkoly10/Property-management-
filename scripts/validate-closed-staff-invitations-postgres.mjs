import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_closed_staff_invitations";
const key = () => quote(randomUUID());
const hash = (value) => createHash("sha256").update(value).digest("hex");
const closedError = /STAFF_INVITATION_WORKSPACE_CLOSED/;
const jwt = (actor) => `set local role authenticated; set local request.jwt.claim.sub=${quote(actor.id)}; set local request.jwt.claim.aal='aal2';`;

function session(connect, isolation = "read committed") {
  const child = connect(database);
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { errors += chunk; });
  child.stdin.on("error", () => {});
  const send = (statement) => child.stdin.write(`${statement}\n`);
  send(`begin isolation level ${isolation}; set local statement_timeout='12s'; select 'PID:'||pg_backend_pid();`);
  return {
    send,
    async result(pattern) {
      for (let attempt = 0; attempt < 240; attempt += 1) {
        const match = output.match(pattern);
        if (match) return match[1];
        if (child.exitCode !== null) break;
        await pause(25);
      }
      throw new Error(`Expected ${pattern} in the disposable PostgreSQL session. ${output} ${errors}`);
    },
    close() { child.stdin.end("rollback;\n\\q\n"); },
  };
}

await withLocalPostgres(async ({ psql, connect, postgres }) => {
  psql("postgres", `create database ${database}`);
  const { selected } = schemaMigrationPlan();
  const index = selected.findIndex(({ version }) => version === "20261204022350");
  assert.ok(index > 0, "The staff invitation fence migration is missing.");
  const basis = replayCurrentSchema(psql, database, { phase: { expandThrough: selected[index - 1].version } });
  const { sql, command, org, episode, admin, predecessor, resident } = prepareMaintenancePostgresFixture(psql, database);
  const service = (call) => JSON.parse(sql(`set role service_role; select public.${call};`));
  const staffWorkspace = () => command(admin, `get_staff_management_workspace(${org})`);
  const tenantRead = () => command(predecessor, "list_operator_organizations()");
  const staffReady = () => command(admin, `get_organization_closure_readiness(${org})`).counts.queuedOrClaimedNotifications;
  const setStatus = (status) => `update public.organizations set status=${quote(status)} where id=${org}`;
  const staffLock = () => `select private.lock_authority_write('staff',${org});`;

  function invitee(name) {
    const person = { id: randomUUID(), email: `${name}@staff-closure-fixture.example.invalid` };
    sql(`insert into auth.users(id,email,email_confirmed_at) values(${quote(person.id)},${quote(person.email)},now());`);
    return person;
  }
  function invitation(person, { token = randomUUID(), operation = key() } = {}) {
    const digest = hash(token);
    const base = `${org},${quote(person.id)},${quote(person.email)},'read_only_auditor','{}'::uuid[],null,null,false,'en-US',
      ${quote(digest)},${quote(digest.slice(0, 10))},null,${operation}`;
    return {
      base: `invite_staff_member(${base})`,
      withActivation: `invite_staff_member(${base},${quote(token)})`,
      withDelivery: `invite_staff_member(${base},${quote(token)},true)`,
      accept: `accept_staff_invitation(${quote(digest)})`,
    };
  }
  const attach = (id, email, kind = "staff") =>
    `attach_invitation_auth_token(${org},${quote(kind)},${quote(id)},${quote(email)},${quote("synthetic-" + hash(id))})`;
  const notification = (id) => JSON.parse(sql(`select to_jsonb(j)||jsonb_build_object('rowVersion',j.xmin::text)
    from private.notification_jobs j where j.organization_id=${org} and j.idempotency_key=${quote("staff-invitation:" + id)};`));

  const retainedRecipient = invitee("retained-pending");
  const retainedCall = invitation(retainedRecipient);
  const retained = command(admin, retainedCall.withDelivery);
  const realReturnDay = sql("select (now() at time zone 'America/New_York')::date;");
  const tenancy = quote(episode.tenancyId);
  assert.equal(command(admin, `transition_tenancy_closeout(${org},${tenancy},'record_return',0,${quote(realReturnDay)},true,${key()})`).state, "returned");
  const requested = command(admin, `record_workspace_closure_action(${org},null,0,'request',${key()})`);
  const reviewed = command(admin, `record_workspace_closure_action(${org},${quote(requested.caseId)},${requested.caseVersion},'review',${key()})`);
  assert.equal(command(admin, `record_workspace_intake_action(${org},0,${quote(reviewed.caseId)},${reviewed.caseVersion},
    'pause',${key()},true)`).organizationStatus, "closing");

  sql(selected[index].sql);
  assert.equal(staffWorkspace().organization.canInviteStaff, true);
  assert.equal(service(attach(retained.invitationId, retainedRecipient.email)).attached, true);
  const activeRecipient = invitee("accepted-during-closing");
  const activeCall = invitation(activeRecipient);
  const activeInvitation = command(admin, activeCall.withDelivery);
  const active = command(activeRecipient, activeCall.accept);
  assert.equal(active.status, "active");
  assert.equal(active.membershipId, activeInvitation.membershipId);
  assert.deepEqual(command(activeRecipient, activeCall.accept), active);
  assert.throws(() => command(admin, invitation(activeRecipient).withDelivery), /MEMBERSHIP_ALREADY_EXISTS/);

  const originalRoster = staffWorkspace();
  const originalWorkspaceAccess = tenantRead();
  const originalNotification = notification(retained.invitationId);
  assert.equal(originalNotification.status, "queued");
  assert.ok(staffReady() > 0);
  // Synthetic final status with queued work exists only to exercise the fences.
  sql(`${setStatus("closed")};`);
  assert.equal(staffWorkspace().organization.canInviteStaff, false);
  assert.deepEqual(staffWorkspace().members, originalRoster.members);
  assert.deepEqual(staffWorkspace().invitations, originalRoster.invitations);
  assert.deepEqual(tenantRead(), originalWorkspaceAccess);
  const freshRecipient = invitee("fresh-after-closing");
  const fresh = invitation(freshRecipient);
  for (const call of [fresh.base, fresh.withActivation, fresh.withDelivery]) {
    assert.throws(() => command(admin, call), closedError);
  }
  for (const call of [retainedCall.base, retainedCall.withActivation, retainedCall.withDelivery]) {
    assert.deepEqual(command(admin, call), { ...retained, idempotentReplay: true });
  }
  assert.throws(() => command(admin, retainedCall.base.replace("'read_only_auditor'", "'property_manager'")), /IDEMPOTENCY_CONFLICT/);
  assert.throws(() => command(retainedRecipient, retainedCall.accept), closedError);
  assert.throws(() => command(resident, retainedCall.accept), /INVITATION_RECIPIENT_MISMATCH/);
  assert.throws(() => command(predecessor, retainedCall.base), /ORGANIZATION_SCOPE_DENIED/);
  assert.deepEqual(command(activeRecipient, activeCall.accept), active);
  assert.deepEqual(service(attach(retained.invitationId, retainedRecipient.email)), { attached: false, workspaceClosed: true });
  assert.deepEqual(notification(retained.invitationId), originalNotification);

  const relationship = JSON.parse(sql(`select jsonb_build_object('id',j.payload->>'invitationId','email',j.recipient_address)
    from private.notification_jobs j where j.organization_id=${org} and j.template_code='resident_invitation'
      and j.status='queued' and j.recipient_address is not null limit 1;`));
  assert.equal(service(attach(relationship.id, relationship.email, "relationship")).attached, true);

  async function waits(behind, ahead) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (sql(`select ${ahead}=any(pg_blocking_pids(${behind}));`) === "t") return;
      await pause(25);
    }
    throw new Error("The writers did not serialize on the workspace staff/closure boundary.");
  }

  sql(`${setStatus("closing")};`);
  const beforeRace = staffReady();
  const admitted = session(connect);
  const observing = session(connect);
  try {
    const admittedPid = Number(await admitted.result(/PID:(\d+)/));
    const observingPid = Number(await observing.result(/PID:(\d+)/));
    const first = invitation(invitee("admission-wins"));
    admitted.send(`${jwt(admin)} select 'INVITED:'||(public.${first.base}->>'invitationId');`);
    await admitted.result(/INVITED:([a-f0-9-]+)/);
    observing.send(`${staffLock()} select id from public.organizations where id=${org} for no key update;
      select 1 from private.workspace_work_admission where organization_id=${org} for update;
      ${jwt(admin)} select 'COUNT:'||(public.get_organization_closure_readiness(${org})->'counts'->>'queuedOrClaimedNotifications');`);
    await waits(observingPid, admittedPid);
    admitted.send("commit;");
    assert.equal(Number(await observing.result(/COUNT:(\d+)/)), beforeRace + 1);
  } finally {
    admitted.close();
    observing.close();
  }

  async function closureWins(actor, call, expected, isolation = "read committed") {
    sql(`${setStatus("closing")};`);
    const closing = session(connect);
    const waiting = session(connect, isolation);
    try {
      const closingPid = Number(await closing.result(/PID:(\d+)/));
      const waitingPid = Number(await waiting.result(/PID:(\d+)/));
      waiting.send(`${jwt(actor)} select 'OLD:'||count(*) from pg_catalog.pg_class;`);
      await waiting.result(/OLD:(\d+)/);
      closing.send(`${staffLock()} ${setStatus("closed")}; select 'CLOSED:locked';`);
      await closing.result(/CLOSED:(locked)/);
      waiting.send(`do $fixture$ begin
        perform public.${call};
        perform set_config('fixture.invite_error','unexpected success',true);
        exception when others then perform set_config('fixture.invite_error',sqlstate||':'||sqlerrm,true);
        end $fixture$; select 'RESULT:'||current_setting('fixture.invite_error');`);
      await waits(waitingPid, closingPid);
      closing.send("commit;");
      assert.match(await waiting.result(/RESULT:([^\n]+)/), expected);
    } finally {
      waiting.close();
      closing.close();
    }
  }
  await closureWins(admin, invitation(invitee("closure-wins")).base, /^23514:STAFF_INVITATION_WORKSPACE_CLOSED$/);
  await closureWins(retainedRecipient, retainedCall.accept, /^23514:STAFF_INVITATION_WORKSPACE_CLOSED$/);
  await closureWins(admin, invitation(invitee("stale-snapshot")).base,
    /^40001:could not serialize access due to concurrent update$/, "repeatable read");
  assert.equal(sql(`select count(*) from audit.audit_events where organization_id=${org}
    and resource_id=${quote(active.membershipId)} and action_code='membership.activated';`), "1");
  assert.deepEqual(notification(retained.invitationId), originalNotification);
  assert.equal(staffReady(), beforeRace + 1);
  console.log(JSON.stringify({ postgres, basis, applied: selected[index].file, genuinePause: true,
    exactReplayAndQueueUnchanged: true, historicalScope: true, relationshipDeliveryUnchanged: true,
    admissionFirstObserved: true, closingFirstDenied: true, staleSnapshotDenied: true }));
});
