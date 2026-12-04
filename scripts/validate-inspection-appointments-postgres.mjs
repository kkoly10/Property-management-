import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prepareMaintenancePostgresFixture, quote } from "./maintenance-postgres-fixture.mjs";
import { schemaMigrationPlan } from "./schema-migration-plan.mjs";
import { replayCurrentSchema, withLocalPostgres } from "./validate-rental-application-local-postgres.mjs";

const key = () => quote(randomUUID());

await withLocalPostgres(async ({ psql, postgres }) => {
  const database = "crecy_inspection_appointments";
  psql("postgres", `create database ${database}`);
  const { selected } = schemaMigrationPlan();
  const index = selected.findIndex(({ version }) => version === "20261204022300");
  assert.ok(index > 0);
  const baseline = replayCurrentSchema(psql, database, { phase: { expandThrough: selected[index - 1].version } });
  const { sql, command, org, episode, admin, predecessor, successor, resident, previousStaff, nextStaff } =
    prepareMaintenancePostgresFixture(psql, database);
  const tenancy = quote(episode.tenancyId);
  const reportDay = sql("select (now() at time zone 'America/New_York')::date::text;");
  const slot = (days, time = "14:30") => quote(sql(`select ((now() at time zone 'America/New_York')::date+${days})::text||'T'||${quote(time)};`));
  const call = (id, version, action, { purpose = "null", local = "null", assignee = "null", reason = "null", report = "null", operation = key(), episodeId = tenancy } = {}) =>
    `record_tenancy_inspection_appointment(${org},${episodeId},${id},${version},${operation},${quote(action)},
      ${purpose},${local}::timestamp,${assignee},${reason},${report})`;
  const list = (actor = admin, episodeId = tenancy, beforeAt = "null", beforeId = "null") =>
    command(actor, `list_tenancy_inspection_appointments(${org},${episodeId},${beforeAt},${beforeId})`);
  const readiness = () => command(admin, `get_organization_closure_readiness(${org})`).counts;
  const review = (action, prior = null) => command(admin, `record_workspace_closure_action(${org},
    ${prior ? quote(prior.caseId) : "null"},${prior?.caseVersion ?? 0},${quote(action)},${key()})`);
  const reviewed = review("review", review("request"));
  const savedReview = () => command(admin, `get_workspace_closure_review(${org})`).case.reviewedReadiness;
  const before = savedReview();
  assert.equal("openInspectionAppointments" in before.readiness.counts, false);
  sql(selected[index].sql);
  assert.equal(readiness().openInspectionAppointments, 0);
  const notificationJobs = () => sql(`select count(*) from private.notification_jobs where organization_id=${org};`);
  const originalNotificationJobs = notificationJobs();

  const resolve = (local, zone) =>
    sql(`select private.resolve_inspection_appointment_start(${quote(local)},${quote(zone)}) at time zone 'UTC';`);
  assert.equal(resolve("2026-03-08 03:30", "America/New_York"), "2026-03-08 07:30:00");
  assert.equal(resolve("2026-11-01 02:30", "America/New_York"), "2026-11-01 07:30:00");
  assert.throws(() => resolve("2026-03-08 02:30", "America/New_York"), /INSPECTION_APPOINTMENT_LOCAL_TIME_INVALID/);
  assert.throws(() => resolve("2026-11-01 01:30", "America/New_York"), /INSPECTION_APPOINTMENT_LOCAL_TIME_INVALID/);
  assert.throws(() => resolve("2026-04-05 01:45", "Australia/Lord_Howe"), /INSPECTION_APPOINTMENT_LOCAL_TIME_INVALID/);
  assert.throws(() => resolve("2026-12-04 03:30", "Invalid/TimeZone"), /INSPECTION_APPOINTMENT_TIME_ZONE_INVALID/);

  const planning = list();
  assert.equal(planning.timeZone, "America/New_York");
  assert.deepEqual(planning.allowedPurposes, ["move_in", "periodic", "move_out"]);
  assert.throws(() => list(successor), /INSPECTION_APPOINTMENTS_NOT_FOUND/);
  assert.throws(() => list(resident), /ORGANIZATION_SCOPE_DENIED|INSPECTION_APPOINTMENTS_NOT_FOUND/);
  assert.throws(() => list(admin, key()), /INSPECTION_APPOINTMENTS_NOT_FOUND/);
  const auditor = { id: randomUUID() };
  sql(`insert into auth.users(id,email) values (${quote(auditor.id)},'inspection-auditor@example.invalid');
    insert into public.organization_memberships(organization_id,user_id,role_code,status)
      values(${org},${quote(auditor.id)},'read_only_auditor','active');`);
  assert.equal(list(auditor).canManage, false);
  assert.deepEqual(list(auditor).candidates, []);

  const first = key();
  const periodic = quote("periodic");
  const schedulingKey = key();
  const appointment = { purpose: periodic, local: slot(7), assignee: quote(previousStaff.membershipId), operation: schedulingKey };
  const initialCall = call(first, 0, "schedule", appointment);
  assert.throws(() => command(auditor, initialCall), /INSPECTION_APPOINTMENTS_NOT_FOUND/);
  assert.throws(() => command(admin, call(first, 0, "schedule", { ...appointment, assignee: quote(nextStaff.membershipId) })),
    /INSPECTION_APPOINTMENT_ASSIGNEE_UNAVAILABLE/);
  assert.throws(() => command(admin, call(first, 0, "schedule", { ...appointment, local: slot(-1) })), /INSPECTION_APPOINTMENT_START_PAST/);
  const initial = command(predecessor, initialCall);
  assert.equal(initial.version, 1);
  assert.deepEqual(command(predecessor, initialCall), initial);
  assert.throws(() => command(predecessor, call(first, 0, "schedule", { ...appointment, local: slot(8) })), /IDEMPOTENCY_CONFLICT/);
  assert.throws(() => command(admin, call(key(), 0, "schedule", { purpose: periodic, local: slot(8) })), /INSPECTION_APPOINTMENT_ALREADY_PLANNED/);
  assert.equal(list().planned[0].assigneeMembershipId, previousStaff.membershipId);
  assert.equal(list(auditor).planned[0].assigneeMembershipId, null);
  assert.equal(readiness().openInspectionAppointments, 1);

  assert.equal(command(admin, `revoke_staff_membership(${quote(previousStaff.membershipId)},${previousStaff.version},
    'Inspection coverage ended',${key()})`).status, "revoked");
  assert.throws(() => command(predecessor, initialCall), /ORGANIZATION_SCOPE_DENIED|INSPECTION_APPOINTMENTS_NOT_FOUND/);
  assert.equal(list().planned[0].assigneeMembershipId, null);
  assert.equal(list().planned[0].assignmentEnded, true);
  const changedTime = slot(8, "10:45");
  const change = call(first, 1, "change", { local: changedTime });
  assert.equal(command(admin, change).version, 2);
  assert.equal(command(admin, change).version, 2);
  assert.throws(() => command(admin, call(first, 1, "change", { local: slot(9) })), /INSPECTION_APPOINTMENT_VERSION_CONFLICT/);
  const [updated] = list().planned;
  assert.equal(updated.scheduledLocal, changedTime.slice(1, -1));
  assert.equal(updated.startsAt, sql(`select to_jsonb(${changedTime}::timestamp at time zone 'America/New_York');`).slice(1, -1));
  assert.equal(updated.assignmentEnded, false);

  const second = key();
  assert.equal(command(admin, call(second, 0, "schedule", { purpose: quote("move_out"), local: slot(9) })).status, "scheduled");
  const report = key();
  const writeReport = (version, finalize) => command(admin, `save_tenancy_condition_inspection(${org},${tenancy},${report},
    ${version},${key()},${periodic},${quote(reportDay)},'[{"label":"Hall","condition":"good"}]'::jsonb,'',${finalize})`);
  writeReport(0, false);
  assert.throws(() => command(admin, call(first, 2, "link_report", { report })), /INSPECTION_APPOINTMENT_REPORT_UNAVAILABLE/);
  const recorded = writeReport(1, true);
  assert.throws(() => command(admin, call(second, 1, "link_report", { report })), /INSPECTION_APPOINTMENT_REPORT_UNAVAILABLE/);

  assert.equal(command(admin, `transition_tenancy_closeout(${org},${tenancy},'record_return',0,
    ${quote(reportDay)},true,${key()})`).state, "returned");
  assert.equal(list().planned.every((item) => item.episodeEnded), true);
  assert.deepEqual(list().allowedPurposes, []);
  assert.throws(() => command(admin, call(first, 2, "change", { local: slot(9) })), /INSPECTION_APPOINTMENT_EPISODE_UNAVAILABLE/);
  assert.equal(command(admin, `record_workspace_intake_action(${org},0,${quote(reviewed.caseId)},${reviewed.caseVersion},
    'pause',${key()},true)`).organizationStatus, "closing");
  assert.equal(readiness().openInspectionAppointments, 2);
  assert.throws(() => command(admin, call(key(), 0, "schedule", { purpose: periodic, local: slot(9) })), /INSPECTION_APPOINTMENT_WORKSPACE_UNAVAILABLE/);
  const link = call(first, 2, "link_report", { report });
  const linked = command(admin, link);
  assert.equal(linked.status, "report_linked");
  assert.deepEqual(command(admin, link), linked);
  assert.equal(list().history[0].inspectionId, recorded.id);
  const cancel = call(second, 1, "cancel", { reason: quote("Keys were returned before the appointment.") });
  // A disposable closed state with an open item tests the final fence directly.
  sql(`update public.organizations set status='closed' where id=${org};`);
  assert.equal(list().canManage, false);
  assert.deepEqual(list().allowedPurposes, []);
  assert.throws(() => command(admin, cancel), /INSPECTION_APPOINTMENT_WORKSPACE_CLOSED/);
  assert.deepEqual(command(admin, link), linked);
  sql(`update public.organizations set status='closing' where id=${org};`);
  assert.equal(command(admin, cancel).status, "canceled");
  const canceled = command(admin, cancel);
  sql(`update public.organizations set status='closed' where id=${org};`);
  assert.deepEqual(command(admin, cancel), canceled);
  assert.equal(readiness().openInspectionAppointments, 0);
  assert.equal(list().planned.length, 0);
  assert.deepEqual(savedReview(), before);
  assert.deepEqual(command(admin, `get_tenancy_condition_inspection(${org},${tenancy},${report})`).version, recorded.version);
  assert.equal(sql(`select count(*) from audit.audit_events where organization_id=${org}
    and resource_type='tenancy_inspection_appointment';`), "5");
  assert.deepEqual(JSON.parse(sql(`select jsonb_build_object('count',count(*),'operations',count(distinct correlation_id),
    'privateFields',count(*) filter (where payload ?| array['reason','cancellationReason','assigneeMembershipId','timeZone','startsAt']))
    from private.outbox_events where organization_id=${org} and aggregate_type='tenancy_inspection_appointment';`)),
  { count: 5, operations: 5, privateFields: 0 });
  assert.equal(notificationJobs(), originalNotificationJobs);
  console.log(JSON.stringify({ postgres, baseline, migration: selected[index].file, propertyLocalDST: true,
    exactProfessionalScope: true, optionalAssigneeRevocation: true, handbackAndPause: true,
    finalizedReportBinding: true, currentReadinessAndImmutableReview: true, replayAndVersion: true }));
});
