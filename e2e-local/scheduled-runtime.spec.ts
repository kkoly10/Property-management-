import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { scheduledJobs } from "../src/lib/runtime/schedule";
import { enrollLocalAuthenticator } from "./financial-fixture-auth";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

type Heartbeat = { job: string; startedAt: string; finishedAt: string; status: number; revision: string; deployment: string };
type Reconciliation = {
  matchesExpectedRelease: boolean;
  generatedAt: string;
  jobs: { job: string; status: number; issues: string[] }[];
};
const observationPath = "/api/v1/platform/runtime-observations";
const localDeployment = "dpl_localRuntimeQualification";

test("scheduled routes record their exact result and settle local work once", async ({ request, browser }, testInfo) => {
  const { admin, command, episode, nonce, org, password, property, read } = await prepareLocalMaintenance();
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
  const charges = () => read<{ chargeId: string; journalId: string; dueOn: string; amount: number; balance: number; workerRunId: string }[]>(
    `select coalesce(jsonb_agg(jsonb_build_object('chargeId',c.id,'journalId',c.journal_transaction_id,
     'dueOn',c.due_date,'amount',c.amount_minor,'workerRunId',j.metadata->>'workerRunId',
     'balance',(select sum(e.debit_minor-e.credit_minor) from public.journal_entries e
       where e.organization_id=c.organization_id and e.journal_transaction_id=c.journal_transaction_id)) order by c.id),'[]')
     from public.charges c join public.journal_transactions j on j.id=c.journal_transaction_id and j.organization_id=c.organization_id
     where c.organization_id=${org} and c.charge_schedule_id=${chargeSchedule};`);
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
  const expectedRelease = {
    deploymentId: localDeployment, deploymentRevision: process.env.CRECY_CRON_E2E_REVISION!,
    cutoverAt: read<string>("select to_json(clock_timestamp());"),
  };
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
  expect(firstCharges[0]).toMatchObject({
    dueOn: dueDate, amount: 110000, balance: 0,
    workerRunId: expect.stringMatching(/^rent-workspace-[0-9a-f]{64}$/),
  });
  expect(grants()).toEqual({ "control.pdf": "issued", "expiry.pdf": "expired" });
  const replay = await invoke();
  expect(charges()).toEqual(firstCharges);
  expect(grants()).toEqual({ "control.pdf": "issued", "expiry.pdf": "expired" });
  expect(replay.map(({ job }) => job)).toEqual(Object.keys(expectedStatuses).sort());
  for (const row of replay) {
    expect(row).toMatchObject({ status: expectedStatuses[row.job], revision: process.env.CRECY_CRON_E2E_REVISION,
      deployment: localDeployment });
    expect(Date.parse(row.startedAt)).toBeGreaterThan(Date.parse(first.find(({ job }) => job === row.job)!.startedAt));
    expect(Date.parse(row.finishedAt)).toBeGreaterThanOrEqual(Date.parse(row.startedAt));
  }
  const manualWorkerStatuses = await test.step("require the independent manual credential and retain scheduler observations", async () => {
    const paths = ["/api/internal/notifications/dispatch", "/api/internal/documents/scan/dispatch"];
    const statuses = [];
    for (const path of paths) {
      const data = { workerRunId: `manual-runtime-${nonce}`, limit: 1,
        ...(path.includes("notifications") ? { channel: "email" } : {}) };
      expect((await request.post(path, { data, headers })).status()).toBe(401);
      const manual = await request.post(path, {
        data, headers: { authorization: `Bearer ${process.env.CRECY_WORKER_E2E_SECRET}` },
      });
      expect(manual.status()).toBe(503);
      statuses.push(manual.status());
    }
    expect(heartbeats()).toEqual(replay);
    return statuses;
  });

  await test.step("download the exact observations after platform MFA and reconcile the original bytes", async () => {
    const deniedAnonymous = await request.get(observationPath);
    expect(deniedAnonymous.status()).toBe(403);
    expect(await deniedAnonymous.json()).toEqual({ error: "Platform administrator access is required." });
    const tenant = await browser.newContext();
    try {
      const page = await tenant.newPage();
      await signIn(page, admin.email, password, "/app");
      const deniedTenant = await page.request.get(observationPath);
      expect(deniedTenant.status()).toBe(403);
      expect(await deniedTenant.json()).toEqual({ error: "Platform administrator access is required." });
    } finally {
      await tenant.close();
    }

    const service = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!,
      { auth: { persistSession: false } });
    const email = `scheduled-platform-${nonce}@example.invalid`;
    const { data, error } = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (error || !data.user?.email_confirmed_at) throw new Error("Could not create the confirmed local platform identity.");
    const actorId = randomUUID();
    expect(read<string>(`insert into private.platform_actors(id,user_id,platform_role,display_name)
      values (${quote(actorId)},${quote(data.user.id)},'platform_admin','Synthetic runtime administrator')
      returning to_json(id);`)).toBe(actorId);
    const platform = await browser.newContext();
    try {
      const page = await platform.newPage();
      await signIn(page, email, password, "/platform");
      const deniedAal1 = await page.request.get(observationPath);
      expect(deniedAal1.status()).toBe(403);
      expect(await deniedAal1.json()).toEqual({ error: "Verify with your authenticator before downloading runtime observations." });
      await page.getByRole("link", { name: "Verify with MFA", exact: true }).click();
      await enrollLocalAuthenticator(page);
      await expect(page).toHaveURL(/\/platform$/);
      await expect(page.getByRole("link", { name: "Download runtime observations", exact: true }))
        .toHaveAttribute("href", observationPath);

      const download = await page.request.get(observationPath);
      expect(download.status()).toBe(200);
      expect(download.headers()["content-disposition"]).toBe('attachment; filename="crecy-runtime-observations.json"');
      expect(download.headers()["cache-control"]).toBe("private, no-store");
      const bytes = await download.body();
      const observation = JSON.parse(bytes.toString("utf8"));
      expect(observation.operations.runtime.heartbeats).toEqual(Object.fromEntries(replay.map((row) => [
        row.job, { startedAt: row.startedAt, finishedAt: row.finishedAt, status: row.status,
          deploymentRevision: row.revision, deploymentId: row.deployment },
      ])));
      expect(Date.parse(observation.generatedAt)).toBeGreaterThan(Date.parse(expectedRelease.cutoverAt));

      await mkdir(testInfo.outputDir, { recursive: true, mode: 0o700 });
      const downloadedPath = testInfo.outputPath("crecy-runtime-observations.json");
      const releasePath = testInfo.outputPath("expected-runtime-release.json");
      const otherReleasePath = testInfo.outputPath("other-runtime-release.json");
      await writeFile(downloadedPath, bytes, { mode: 0o600 });
      await writeFile(releasePath, JSON.stringify(expectedRelease), { mode: 0o600 });
      await writeFile(otherReleasePath, JSON.stringify({ ...expectedRelease, deploymentId: "dpl_OtherLocalRuntime" }), { mode: 0o600 });
      const reconcile = (release: string) => {
        const run = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
          "scripts/reconcile-runtime-heartbeats.mjs", release, downloadedPath],
          { encoding: "utf8", timeout: 10_000 });
        expect(run.error).toBeUndefined();
        expect(run.status).toBe(1);
        expect(run.stderr).toBe("");
        return JSON.parse(run.stdout) as Reconciliation;
      };
      const exact = reconcile(releasePath);
      const other = reconcile(otherReleasePath);
      expect(exact.matchesExpectedRelease).toBe(false);
      expect(exact.generatedAt).toBe(observation.generatedAt);
      expect(exact.jobs.map(({ job, status, issues }) => ({ job, status, issues }))).toEqual([
        { job: "recurring-charges", status: 200, issues: [] },
        { job: "notifications", status: 503, issues: ["Failed"] },
        { job: "document-scans", status: 503, issues: ["Failed"] },
        { job: "operational-sweep", status: 200, issues: [] },
      ]);
      expect(other.matchesExpectedRelease).toBe(false);
      expect(other.jobs).toHaveLength(4);
      expect(other.jobs.every((job) => job.issues.includes("Deployment ID differs from the expected release"))).toBe(true);
      await testInfo.attach("runtime-observation-reconciliation", {
        body: JSON.stringify({
          deploymentId: expectedRelease.deploymentId, deploymentRevision: expectedRelease.deploymentRevision,
          generatedAt: exact.generatedAt, observationSha256: createHash("sha256").update(bytes).digest("hex"),
          anonymousStatus: deniedAnonymous.status(), nonPlatformStatus: 403, platformAal1Status: deniedAal1.status(),
          platformAal2Status: download.status(), manualWorkerStatuses, jobs: exact.jobs,
          otherDeploymentRejected: true, observationMatchedNativeHeartbeats: true,
        }),
        contentType: "application/json",
      });
    } finally {
      await platform.close();
    }
  });
  expect(fixtureQueues()).toEqual(beforeQueues);
  const afterEffects = providerEffects();
  expect(afterEffects).toEqual(beforeEffects);
  expect(Object.values(afterEffects)).toEqual([0, 0, 0, 0, 0]);
  await testInfo.attach("scheduled-runtime-native-readback", {
    body: JSON.stringify({ unauthorized: scheduledJobs.length, heartbeats: replay, grantedCharge: firstCharges[0], grants: grants(), providerEffects: afterEffects }),
    contentType: "application/json",
  });
});
