import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { scheduledJobs } from "../src/lib/runtime/schedule";
import { prepareLocalMaintenance } from "./maintenance-fixture";

type Heartbeat = { job: string; startedAt: string; finishedAt: string; status: number; revision: string; deployment: string };

test("scheduled routes record their exact result and settle local work once", async ({ request }, testInfo) => {
  const { admin, command, episode, nonce, org, property, read } = await prepareLocalMaintenance();
  const chargeSchedule = quote(episode.chargeScheduleId);
  // Make the exact synthetic schedule due on the property's current local date, including near UTC midnight.
  const dueDate = read<string>(`update public.charge_schedules s set next_run_on=(clock_timestamp() at time zone p.time_zone)::date
    from public.properties p where s.organization_id=${org} and s.id=${chargeSchedule} and p.id=${property}
    returning to_json(s.next_run_on);`);
  const createGrant = (name: string) => command(admin, `create_document_upload_grant(${org},'property',${property},'notice',
    ${quote(`Cron fixture ${name}`)},${quote(`${name}.pdf`)},'application/pdf',120,${quote(`cron-${name}-grant-${nonce}`)})`);
  const control = createGrant("control");
  const grant = createGrant("expiry");
  const expiryId = quote(grant.grantId);
  // Age only the selected synthetic grant so the normal housekeeping command can expire it.
  const aged = read<string>(`update private.upload_grants set expires_at=clock_timestamp()-interval '1 minute'
    where organization_id=${org} and id=${expiryId} returning to_json(id);`);
  expect(aged).toBe(grant.grantId);

  const heartbeats = () => read<Heartbeat[]>(`select coalesce(jsonb_agg(jsonb_build_object('job',job,'startedAt',started_at,
    'finishedAt',finished_at,'status',status,'revision',deployment_revision,'deployment',deployment_id) order by job),'[]')
    from private.runtime_heartbeats;`);
  const charges = () => read<{ chargeId: string; journalId: string; dueOn: string; amount: number; balance: number }[]>(
    `select coalesce(jsonb_agg(jsonb_build_object('chargeId',c.id,'journalId',c.journal_transaction_id,
     'dueOn',c.due_date,'amount',c.amount_minor,'balance',(select sum(e.debit_minor-e.credit_minor) from public.journal_entries e
       where e.organization_id=c.organization_id and e.journal_transaction_id=c.journal_transaction_id)) order by c.id),'[]')
     from public.charges c where c.organization_id=${org} and c.charge_schedule_id=${chargeSchedule};`);
  const grants = () => read<Record<string, string>>(`select jsonb_object_agg(original_filename,status)
    from private.upload_grants where organization_id=${org} and id in (${quote(control.grantId)},${expiryId});`);
  const providerEffects = () => read<Record<string, number>>(`select jsonb_build_object(
    'stripeConnections',(select count(*) from public.provider_connections),
    'paymentWebhooks',(select count(*) from private.provider_webhook_events),
    'billingWebhooks',(select count(*) from private.platform_billing_events),
    'mailEvents',(select count(*) from private.resend_notification_events),
    'notificationDeliveries',(select count(*) from private.notification_deliveries));`);
  const fixtureQueues = () => read<Record<string, string>>(`select jsonb_object_agg(id,status)
      from private.notification_jobs where organization_id=${org};`);

  const before = heartbeats();
  const beforeEffects = providerEffects();
  const beforeQueues = fixtureQueues();
  const grantStates = { "control.pdf": "issued", "expiry.pdf": "issued" };
  expect(grants()).toEqual(grantStates);
  expect(charges()).toEqual([]);
  for (const { path } of scheduledJobs) expect((await request.get(path)).status()).toBe(401);
  expect(heartbeats()).toEqual(before);
  expect(charges()).toEqual([]);
  expect(grants()).toEqual(grantStates);

  const headers = { authorization: `Bearer ${process.env.CRECY_CRON_E2E_SECRET}` };
  const expectedStatuses: Record<string, number> = {
    "recurring-charges": 200, notifications: 503, "document-scans": 503, "operational-sweep": 200,
  };
  const invoke = async () => {
    for (const { path } of scheduledJobs) {
      const job = path.split("/").at(-1)!;
      const response = await request.get(path, { headers });
      expect(response.status(), `${job}: ${await response.text()}`).toBe(expectedStatuses[job]);
    }
    return heartbeats();
  };
  const first = await invoke();
  const firstCharges = charges();
  expect(firstCharges).toHaveLength(1);
  expect(firstCharges[0]).toMatchObject({ dueOn: dueDate, amount: 110000, balance: 0 });
  expect(grants()).toEqual({ "control.pdf": "issued", "expiry.pdf": "expired" });
  const replay = await invoke();
  expect(charges()).toEqual(firstCharges);
  expect(grants()).toEqual({ "control.pdf": "issued", "expiry.pdf": "expired" });
  expect(replay.map(({ job }) => job)).toEqual(Object.keys(expectedStatuses).sort());
  for (const row of replay) {
    expect(row).toMatchObject({ status: expectedStatuses[row.job], revision: process.env.CRECY_CRON_E2E_REVISION,
      deployment: "dpl_localRuntimeQualification" });
    expect(Date.parse(row.startedAt)).toBeGreaterThan(Date.parse(first.find(({ job }) => job === row.job)!.startedAt));
    expect(Date.parse(row.finishedAt)).toBeGreaterThanOrEqual(Date.parse(row.startedAt));
  }
  expect(fixtureQueues()).toEqual(beforeQueues);
  const afterEffects = providerEffects();
  expect(afterEffects).toEqual(beforeEffects);
  expect(Object.values(afterEffects)).toEqual([0, 0, 0, 0, 0]);
  await testInfo.attach("scheduled-runtime-native-readback", {
    body: JSON.stringify({ unauthorized: scheduledJobs.length, heartbeats: replay, grantedCharge: firstCharges[0], grants: grants(), providerEffects: afterEffects }),
    contentType: "application/json",
  });
});
