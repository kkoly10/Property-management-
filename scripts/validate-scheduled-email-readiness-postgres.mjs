import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const database = "crecy_scheduled_email_readiness";
const migrationVersion = "20261211045901";

await withLocalPostgres(async ({ psql, postgres }) => {
  psql("postgres", `create database ${database}`);
  const { selected, counts, sha256 } = schemaMigrationPlan();
  const index = selected.findIndex(({ version }) => version === migrationVersion);
  assert.ok(index > 0, "Missing scheduled email observation expansion.");
  const lastBaselineExpand = selected[index - 1].version;
  replayCurrentSchema(psql, database, { phase: { expandThrough: lastBaselineExpand } });
  const run = (statement) => psql(database, statement, { script: true });
  const [admin, support, ordinary] = Array.from({ length: 3 }, () => quote(randomUUID()));
  run(`insert into auth.users(id,email,email_confirmed_at) values
    (${admin},'scheduled-email-admin@example.invalid',now()),(${support},'scheduled-email-support@example.invalid',now()),
    (${ordinary},'scheduled-email-ordinary@example.invalid',now());
    insert into private.platform_actors(user_id,platform_role,status,display_name) values
    (${admin},'platform_admin','active','Synthetic diagnostics administrator'),
    (${support},'support_agent','active','Synthetic diagnostics support');`);

  const observe = (who = admin, level = "aal2") => JSON.parse(run(`set role authenticated;
    set request.jwt.claim.sub=${who}; set request.jwt.claim.aal=${quote(level)};
    select public.platform_business_overview_with_runtime();`)).operations;
  const worker = (command) => JSON.parse(run(`set role service_role; select public.${command};`));
  const seed = (channel, status, when) => JSON.parse(run(`insert into private.notification_jobs(
      recipient_user_id,channel,status,available_at,template_code,locale,payload,idempotency_key)
    values(${ordinary},${quote(channel)},${quote(status)},now()+${quote(when)}::interval,
      'synthetic_runtime_observation','en-US','{}',${quote(randomUUID())})
    returning jsonb_build_object('id',id,'availableAt',available_at);`));
  const state = () => run("select jsonb_agg(to_jsonb(j) order by j.id) from private.notification_jobs j;");

  const inApp = seed("in_app", "queued", "-4 hours");
  seed("in_app", "dead_letter", "-5 hours");
  seed("sms", "failed", "-3 hours");
  seed("push", "queued", "-2 hours");
  seed("email", "queued", "1 day");
  seed("email", "processing", "-1 day");
  seed("email", "canceled", "-6 hours");
  const baseline = observe();
  assert.equal(baseline.runtime.oldestDueNotificationAt, inApp.availableAt);
  assert.equal(baseline.notificationJobsByStatus.failed, 1);
  assert.equal(baseline.notificationJobsByStatus.dead_letter, 1);
  assert.equal(Object.hasOwn(baseline.runtime, "scheduledEmail"), false);

  run(selected[index].sql);
  for (const entry of selected.slice(index + 1).filter(({ directory }) => directory === "migrations")) run(entry.sql);
  const empty = { readyCount: 0, oldestReadyAt: null, failedCount: 0 };
  const beforeRead = state();
  const measured = observe();
  const { scheduledEmail, ...legacyRuntime } = measured.runtime;
  assert.deepEqual(scheduledEmail, empty);
  assert.deepEqual(legacyRuntime, baseline.runtime);
  assert.deepEqual(measured.notificationJobsByStatus, baseline.notificationJobsByStatus);
  assert.equal(state(), beforeRead);
  assert.throws(() => observe(admin, "aal1"), /MFA_STEP_UP_REQUIRED/);
  assert.throws(() => observe(support), /NOT_PLATFORM_ADMIN/);
  assert.throws(() => observe(ordinary), /NOT_PLATFORM_ADMIN/);
  assert.throws(() => run("set role anon; select public.platform_business_overview_with_runtime();"), /permission denied/);

  const oldestEmail = seed("email", "queued", "-29 minutes");
  const laterEmail = seed("email", "queued", "-2 minutes");
  seed("email", "dead_letter", "-2 hours");
  seed("email", "failed", "-3 hours");
  seed("email", "sent", "-4 hours");
  const queued = state();
  assert.deepEqual(observe().runtime.scheduledEmail, {
    readyCount: 2, oldestReadyAt: oldestEmail.availableAt, failedCount: 2,
  });
  assert.equal(observe().runtime.oldestDueNotificationAt, inApp.availableAt);
  assert.equal(state(), queued);

  const claim = "synthetic-email-observation-claim";
  const claimed = worker(`claim_notification_jobs_v2('email',1,${quote(claim)})`);
  assert.equal(claimed.jobs[0].notificationJobId, oldestEmail.id);
  assert.deepEqual(observe().runtime.scheduledEmail, {
    readyCount: 1, oldestReadyAt: laterEmail.availableAt, failedCount: 2,
  });
  assert.equal(worker(`fail_notification_attempt(${quote(oldestEmail.id)},${quote(claim)},'SYNTHETIC_DIAGNOSTIC_FAILURE',false)`).status,
    "dead_letter");
  assert.deepEqual(observe().runtime.scheduledEmail, {
    readyCount: 1, oldestReadyAt: laterEmail.availableAt, failedCount: 3,
  });
  assert.equal(run("select count(*) from private.notification_deliveries where status in ('accepted','delivered');"), "0");

  console.log(JSON.stringify({ postgres, migrations: { counts, sha256 }, legacyAggregatePreserved: true,
    staleNonEmailIgnoresEmailHealth: true, futureCanceledAndClaimedExcluded: true,
    realEmailClaimAndLocalFailureObserved: true, privilegedMfaRequired: true, providerReceipts: 0 }));
});
