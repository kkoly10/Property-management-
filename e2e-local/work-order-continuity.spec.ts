import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { seedOperatorResidentDirectoryTenancies } from "../scripts/operator-resident-directory-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";
import { submittedNextActionFields } from "./submitted-next-action-form";

type VisitCommand = {
  organizationId: string;
  expectedVersion: number;
  operationId: string;
  action: string;
  reason: string;
  scheduledStart: string | null;
  scheduledEnd: string | null;
};

const futureWindow = () => {
  const start = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 60 * 60_000);
  const end = new Date(start.getTime() + 60 * 60_000);
  return { start: start.toISOString().slice(0, 16), end: end.toISOString().slice(0, 16) };
};
const propertyTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", timeZoneName: "short",
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit",
});

test("a scoped successor takes over an interrupted vendor repair and preserves resident updates", async ({ browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3128");
  const fixture = await prepareLocalMaintenance();
  const { admin, predecessor, successor, resident, password, org, property, today, previousStaff, nextStaff, createOrder, transition, read, command } = fixture;
  const baseTime = Math.ceil(Date.now() / 60_000) * 60_000;
  const preferences = [48, 72].map((hours) => ({
    start: new Date(baseTime + hours * 3_600_000).toISOString(),
    end: new Date(baseTime + (hours + 1) * 3_600_000).toISOString(),
  }));
  const repair = createOrder(predecessor, "browser continuity", 140000, preferences);
  const order = quote(repair.workOrderId);
  const followUpsPath = "/app/follow-ups";
  const operatorPath = `/app/maintenance/${repair.requestId}`;
  const exactOrderPath = `${operatorPath}?workOrder=${repair.workOrderId}`;
  const exactFollowUpPath = `${exactOrderPath}#follow-up-${repair.workOrderId}`;
  const residentPath = `/maintenance/${repair.requestId}`;
  const visitPath = `/api/v1/work-orders/${repair.workOrderId}/visits`;
  const transitionPath = `/api/v1/work-orders/${repair.workOrderId}/transitions`;
  const assigned = transition(predecessor, repair.workOrderId, 1, "accept");
  const original = transition(predecessor, repair.workOrderId, assigned.version, "schedule");
  expect(original.status).toBe("scheduled");

  const work = () => read<{ version: number; status: string; organization_id: string; scheduled_start: string; scheduled_end: string }>(
    `select to_jsonb(w) from public.work_orders w where id=${order};`);
  const approvals = () => read<Record<string, unknown>[]>(`select jsonb_agg(to_jsonb(r) order by r.id)
    from public.owner_approval_requests r where r.work_order_id=${order};`);
  const followUp = () => read<{ revision: number; assignee_membership_id: string; due_on: string; waiting_reason: string } | null>(
    `select coalesce((select to_jsonb(f) from private.operational_follow_ups f where f.work_order_id=${order}),'null'::jsonb);`);
  const followUpFootprint = () => read<{ record: ReturnType<typeof followUp>; audits: string[]; outbox: string[] }>(`
    select jsonb_build_object('record',(select to_jsonb(f) from private.operational_follow_ups f
      where f.organization_id=${org} and f.work_order_id=${order}),
      'audits',(select coalesce(jsonb_agg(a.id order by a.id),'[]'::jsonb) from audit.audit_events a
        where a.organization_id=${org} and a.resource_id=${order} and a.action_code='operational_follow_up.recorded'),
      'outbox',(select coalesce(jsonb_agg(e.id order by e.id),'[]'::jsonb) from private.outbox_events e
        where e.organization_id=${org} and e.aggregate_id=${order} and e.event_type='operational_follow_up.recorded'));`);
  const visitEvents = () => read<{ id: string; action: string; actor_user_id: string; previous_start: string; previous_end: string;
    scheduled_start: string; scheduled_end: string; reason: string; work_order_version: number }[]>(`
    select jsonb_agg(to_jsonb(v) order by v.work_order_version) from private.work_order_visit_events v where v.work_order_id=${order};`);
  const previousWindow = work();
  expect(Date.parse(previousWindow.scheduled_end)).toBeLessThan(Date.now());
  const pendingApprovals = approvals();
  expect(pendingApprovals).toHaveLength(2);
  expect(pendingApprovals.every(({ status }) => status === "pending")).toBe(true);
  const { dueOn, revisedDueOn } = read<{ dueOn: string; revisedDueOn: string }>(`select jsonb_build_object(
    'dueOn',${quote(today)}::date-2,'revisedDueOn',${quote(today)}::date+2);`);
  const followUpCursor = (due: string) => `${followUpsPath}?${new URLSearchParams({ kind: "work_order", id: repair.workOrderId, due })}`;
  const originalCursor = followUpCursor(dueOn);
  const notes = {
    no_show: "Vendor did not attend the original fixture window",
    reschedule: "Confirmed alternative window with the fixture vendor",
    parts_delay: "Internal supplier reference and component backorder",
    resume_after_parts: "Replacement component arrived at the fixture unit",
  };

  const contexts = await Promise.all([
    browser.newContext({ baseURL, timezoneId: "UTC", viewport: { width: 1024, height: 900 } }),
    browser.newContext({ baseURL, timezoneId: "UTC", viewport: { width: 768, height: 920 } }),
    browser.newContext({ baseURL, timezoneId: "UTC", viewport: { width: 390, height: 844 } }),
  ]);
  const [formerPage, nextPage, residentPage] = await Promise.all(contexts.map((context) => context.newPage()));
  const waitForPost = (page: Page, path: string) => page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === path);

  async function expectAcceptedCursor(page: Page, href: string) {
    await page.goto(href);
    await expect(page.getByRole("heading", { name: "1 open case", exact: true })).toBeVisible();
    await expect(page.getByText("No more cases on this page.", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "First page", exact: true })).toHaveAttribute("href", followUpsPath);
  }

  async function expectUnavailableCursor(page: Page) {
    await page.goto(originalCursor);
    await expect(page.getByText("This page link is invalid or no longer available.", { exact: false })).toBeVisible();
    await expect(page.getByRole("link", { name: "Start at the first page", exact: true })).toHaveAttribute("href", followUpsPath);
    await expect(page.getByText("No more cases on this page.", { exact: true })).toHaveCount(0);
    await expect(page.locator(`a[href="${exactFollowUpPath}"]`)).toHaveCount(0);
  }

  async function recordVisit(page: Page, action: keyof typeof notes, expectedVersion: number, window?: ReturnType<typeof futureWindow>) {
    const panel = page.locator("#visit-updates");
    await panel.getByLabel("Update to record").selectOption(action);
    if (window) {
      await panel.getByLabel("Starts", { exact: true }).fill(window.start);
      await panel.getByLabel("Ends", { exact: true }).fill(window.end);
    }
    await panel.getByLabel("Internal reason").fill(notes[action]);
    const saved = waitForPost(page, visitPath);
    await panel.getByRole("button", { name: "Record visit update", exact: true }).click();
    const result = await saved;
    expect(result.status(), await result.text()).toBe(200);
    const receipt = await result.json() as { eventId: string; version: number; status: string; replayed: boolean };
    expect(receipt).toMatchObject({ version: expectedVersion + 1, replayed: false });
    await expect(panel.getByRole("list", { name: "Recorded work-order visits" }).getByText(notes[action], { exact: true })).toBeVisible();
    return { ...receipt, request: result.request().postDataJSON() as VisitCommand };
  }

  async function expectResidentUpdate(label: string) {
    await residentPage.reload();
    const card = residentPage.getByRole("region", { name: "Visit update" });
    await expect(card).toContainText(label);
    for (const note of Object.values(notes)) await expect(residentPage.getByText(note, { exact: true })).toHaveCount(0);
    await expect(residentPage.getByText("Handoff fixture vendor", { exact: true })).toHaveCount(0);
    return card;
  }

  try {
    await signIn(formerPage, predecessor.email, password, operatorPath);
    await signIn(nextPage, successor.email, password, followUpsPath);
    await signIn(residentPage, resident.email, password, residentPath);
    const currentVisit = residentPage.getByRole("region", { name: "Scheduled visit" });
    const initialWindow = [previousWindow.scheduled_start, previousWindow.scheduled_end].map((value) => propertyTime.format(new Date(value)));
    await expect(currentVisit.locator("time")).toHaveText(initialWindow);
    await expect(residentPage.getByRole("region", { name: "Visit update" })).toHaveCount(0);
    const requestedTimes = residentPage.getByText("Preferred visits", { exact: true }).locator("..").getByRole("listitem");
    await expect(requestedTimes).toHaveCount(preferences.length);
    for (const [index, { start, end }] of preferences.entries()) {
      const timestamps = requestedTimes.nth(index).locator("time");
      await expect(timestamps).toHaveText([propertyTime.format(new Date(start)), propertyTime.format(new Date(end))]);
      await expect(timestamps.first()).toHaveAttribute("datetime", start);
      await expect(timestamps.last()).toHaveAttribute("datetime", end);
    }
    const window = futureWindow();
    const held = await test.step("record missed attendance, the replacement window, and the parts delay", async () => {
      const foreign = await formerPage.request.post(visitPath, { headers: { origin: "http://127.0.0.1:4555" }, data: {
        organizationId: previousWindow.organization_id, expectedVersion: original.version, operationId: randomUUID(),
        action: "no_show", reason: notes.no_show, scheduledStart: null, scheduledEnd: null,
      } });
      expect(foreign.status()).toBe(403);
      const missed = await recordVisit(formerPage, "no_show", original.version);
      expect(missed.status).toBe("accepted");
      await expectResidentUpdate("Missed vendor appointment");
      await expect(currentVisit).toHaveCount(0);
      const replacement = await recordVisit(formerPage, "reschedule", missed.version, window);
      expect(replacement.status).toBe("scheduled");
      expect(replacement.request.scheduledStart).toBe(`${window.start}:00.000Z`);
      const startsAt = propertyTime.format(new Date(`${window.start}:00Z`));
      const endsAt = propertyTime.format(new Date(`${window.end}:00Z`));
      await expect(formerPage.locator("#visit-updates").getByText("New visit", { exact: false })).toContainText(startsAt);
      await expect(formerPage.locator("dt", { hasText: /^Schedule$/ }).locator("..")).toContainText(startsAt);
      const residentVisit = await expectResidentUpdate("Rescheduled visit");
      await expect(currentVisit.locator("time")).toHaveText([startsAt, endsAt]);
      await expect(residentVisit.locator("time")).toHaveCount(1);

      // The operator records the vendor arriving before the replacement window in this fixture.
      const began = waitForPost(formerPage, transitionPath);
      await formerPage.getByRole("button", { name: "Mark started", exact: true }).click();
      const response = await began;
      expect(response.status(), await response.text()).toBe(200);
      const started = await response.json();
      expect(started).toMatchObject({ version: replacement.version + 1, status: "in_progress" });
      const recordedVisit = await expectResidentUpdate("Rescheduled visit");
      await expect(currentVisit).toHaveCount(0);
      await expect(recordedVisit.getByText("Recorded replacement window", { exact: false }).locator("time")).toHaveText([startsAt, endsAt]);
      const waiting = await recordVisit(formerPage, "parts_delay", started.version);
      expect(waiting.status).toBe("in_progress");
      await expectResidentUpdate("Waiting for parts");
      await formerPage.getByLabel("Responsible teammate").selectOption(previousStaff.membershipId);
      await formerPage.getByLabel("Follow-up date").fill(dueOn);
      await formerPage.getByLabel("Waiting for", { exact: true }).selectOption("vendor");
      await formerPage.getByRole("button", { name: "Save follow-up", exact: true }).click();
      await expect.poll(followUp).toMatchObject({ revision: 1, assignee_membership_id: previousStaff.membershipId, due_on: dueOn, waiting_reason: "vendor" });
      return waiting;
    });

    const savedFollowUp = followUpFootprint();
    expect(savedFollowUp.audits).toHaveLength(1);
    expect(savedFollowUp.outbox).toHaveLength(1);

    await test.step("verify exact property scope, transfer staff access, and deny the old session", async () => {
      const resume: VisitCommand = { ...held.request, expectedVersion: held.version, action: "resume_after_parts",
        operationId: randomUUID(), reason: notes.resume_after_parts };
      const denied = await nextPage.request.post(visitPath, { data: resume, headers: { origin: baseURL! } });
      expect(denied.status()).toBe(404);
      await nextPage.goto(followUpsPath);
      await expect(nextPage.locator(`a[href="${exactFollowUpPath}"]`)).toHaveCount(0);
      await expectAcceptedCursor(formerPage, originalCursor);
      await expectUnavailableCursor(nextPage);
      await formerPage.goto(operatorPath);
      await expect(formerPage.getByRole("heading", { name: "Fixture repair browser continuity", exact: true })).toBeVisible();
      expect(followUpFootprint()).toEqual(savedFollowUp);

      // The fixture uses the actual MFA-gated staff RPCs as the organization owner, with no invitation delivery.
      const newScope = command(admin, `replace_staff_property_scopes(${quote(nextStaff.membershipId)},array[${property}]::uuid[],
        ${nextStaff.version},'Cover the interrupted fixture repair',${quote(randomUUID())})`);
      expect(newScope.propertyIds).toEqual([fixture.primaryProperty]);
      const revoked = command(admin, `revoke_staff_membership(${quote(previousStaff.membershipId)},${previousStaff.version},
        'Fixture property operations assignment ended',${quote(randomUUID())})`);
      expect(revoked.status).toBe("revoked");
      const oldRetry = await formerPage.request.post(visitPath, { data: held.request, headers: { origin: baseURL! } });
      expect(oldRetry.status()).toBe(409);
      await formerPage.reload();
      await expect(formerPage.getByRole("heading", { name: "Fixture repair browser continuity", exact: true })).toHaveCount(0);
      expect(visitEvents()).toHaveLength(3);
    });

    await test.step("recover the unassigned queue item and resume the repair from the successor session", async () => {
      await expectAcceptedCursor(nextPage, originalCursor);
      await nextPage.getByRole("link", { name: "First page", exact: true }).click();
      const exactCase = nextPage.locator(`a[href="${exactFollowUpPath}"]`);
      await expect(exactCase).toContainText("Unassigned");
      await expect(exactCase).toContainText("Waiting for vendor");
      await expect(exactCase).toContainText(`Overdue · ${dueOn}`);
      expect(followUpFootprint()).toEqual(savedFollowUp);
      await exactCase.click();
      await expect(nextPage).toHaveURL(new URL(exactFollowUpPath, baseURL).href);
      await expect(nextPage.getByText("The previous assignee no longer has access. Choose a new assignee.")).toBeVisible();
      await expect(nextPage.getByLabel("Follow-up date")).toHaveValue(dueOn);
      await nextPage.getByLabel("Responsible teammate").selectOption(nextStaff.membershipId);
      await nextPage.getByLabel("Follow-up date").fill(revisedDueOn);
      const panel = nextPage.locator(`#follow-up-${repair.workOrderId}`);
      const save = panel.getByRole("button", { name: "Save follow-up", exact: true });
      const originalRequest = (url: URL) => url.href === new URL(exactOrderPath, baseURL).href;
      const attempts: { action: string; fields: Record<string, string> }[] = [];
      const receipts = (operationId: string) => read<Record<string, unknown>[]>(`
        select coalesce(jsonb_agg(r.response_body),'[]'::jsonb)
        from private.idempotency_records r where r.organization_id=${org} and r.actor_user_id=${quote(successor.id)}
          and r.route='RecordOperationalFollowUp' and r.resource_id=${order}
          and r.state='completed' and r.idempotency_key=${quote(operationId)};`);
      await nextPage.route(originalRequest, async (route) => {
        const request = route.request();
        const action = request.headers()["next-action"];
        if (request.method() !== "POST" || !action) return route.continue();
        const fields = await submittedNextActionFields(request);
        attempts.push({ action, fields });
        const response = await route.fetch({ maxRedirects: 0, maxRetries: 0 });
        expect(response.status()).toBe(200);
        if (attempts.length === 1) await route.abort("connectionreset");
        else await route.fulfill({ response });
      });
      try {
        await save.click();
        await expect(panel.getByRole("alert")).toContainText("The follow-up could not be confirmed.");
        await expect(panel.getByLabel("Responsible teammate")).toBeDisabled();
        await expect(panel.getByLabel("Follow-up date")).toHaveValue(revisedDueOn);
        await expect(panel.getByLabel("Follow-up date")).toBeDisabled();
        await expect(panel.getByLabel("Waiting for", { exact: true })).toHaveValue("vendor");
        await expect(panel.getByRole("link", { name: "Check this follow-up" })).toHaveAttribute("href", `#follow-up-${repair.workOrderId}`);
        expect(attempts).toHaveLength(1);
        const submitted = attempts[0].fields;
        expect(submitted).toEqual({ organizationId: previousWindow.organization_id, expectedActorId: successor.id,
          kind: "work_order", resourceId: repair.workOrderId, requestId: repair.requestId, expectedRevision: "1",
          operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), assignee: nextStaff.membershipId, dueOn: revisedDueOn, waiting: "vendor" });
        const committed = followUpFootprint();
        expect(committed.record).toMatchObject({ revision: 2, assignee_membership_id: nextStaff.membershipId, due_on: revisedDueOn, waiting_reason: "vendor" });
        const operationReceipts = receipts(submitted.operationId);
        expect(operationReceipts).toEqual([{ revision: 2, assigneeMembershipId: nextStaff.membershipId, dueOn: revisedDueOn, waitingReason: "vendor" }]);
        expect(committed.audits).toHaveLength(savedFollowUp.audits.length + 1);
        expect(committed.outbox).toHaveLength(savedFollowUp.outbox.length + 1);

        const retried = waitForPost(nextPage, operatorPath);
        const retryButton = panel.getByRole("button", { name: "Retry same follow-up", exact: true });
        await retryButton.click();
        expect((await retried).status()).toBe(200);
        await expect(retryButton).toHaveCount(0);
        await expect(save).toBeEnabled();
        expect(attempts).toHaveLength(2);
        expect(attempts[1]).toEqual(attempts[0]);
        expect(followUpFootprint()).toEqual(committed);
        expect(receipts(submitted.operationId)).toEqual(operationReceipts);
        await testInfo.attach("exact-follow-up-save-recovery", { contentType: "application/json", body: JSON.stringify({
          workOrderId: repair.workOrderId, maintenanceRequestId: repair.requestId, expectedRevision: 1, revision: committed.record?.revision,
          dueOn: revisedDueOn, confirmedAssigneeMembershipId: nextStaff.membershipId, receiptCount: operationReceipts.length,
          auditCount: committed.audits.length - savedFollowUp.audits.length, outboxCount: committed.outbox.length - savedFollowUp.outbox.length,
          identicalReplay: true, originalOperatorDenied: true,
        }) });
      } finally {
        await nextPage.unroute(originalRequest);
      }

      const reassigned = followUpFootprint();
      expect(reassigned.record?.revision).toBe(2);
      expect(reassigned.audits).toHaveLength(2);
      expect(reassigned.audits).toEqual(expect.arrayContaining(savedFollowUp.audits));
      expect(reassigned.outbox).toHaveLength(2);
      expect(reassigned.outbox).toEqual(expect.arrayContaining(savedFollowUp.outbox));
      await expectAcceptedCursor(nextPage, followUpCursor(revisedDueOn));
      await expectUnavailableCursor(nextPage);
      await nextPage.getByRole("link", { name: "Start at the first page", exact: true }).click();
      await expect(exactCase).toHaveCount(1);
      await expect(exactCase.locator(`time[datetime="${revisedDueOn}"]`)).toHaveText(revisedDueOn);
      await expect(exactCase).toContainText("Waiting for vendor");
      await exactCase.click();
      await expect(nextPage).toHaveURL(new URL(exactFollowUpPath, baseURL).href);
      await expect(nextPage.getByLabel("Follow-up date")).toHaveValue(revisedDueOn);
      expect(followUpFootprint()).toEqual(reassigned);
      await testInfo.attach("follow-up-cursor-scope-recovery", { contentType: "application/json", body: JSON.stringify({
        workOrderId: repair.workOrderId, maintenanceRequestId: repair.requestId, originalDueOn: dueOn, updatedDueOn: revisedDueOn,
        originalCursorAccepted: true, outOfScopeCursorDenied: true, successorCursorAcceptedAfterScopeTransfer: true,
        staleCursorDeniedAfterDueChange: true, exactCaseRecovered: true, followUpRevision: reassigned.record?.revision,
        followUpAudits: reassigned.audits.length, followUpOutboxEvents: reassigned.outbox.length, readSideEffects: false,
      }) });

      const resumed = await recordVisit(nextPage, "resume_after_parts", held.version);
      expect(resumed.status).toBe("in_progress");
      await expectResidentUpdate("Repair resumed");
      await expect.poll(() => residentPage.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
        .toBeLessThanOrEqual(1);
      await residentPage.screenshot({ path: testInfo.outputPath("390px-repair-resumed.png"), fullPage: true });
    });

    await test.step("filter the successor queue and reopen an exact waiting case", async () => {
      const overdue = createOrder(successor, "overdue filter control", 1000);
      const undated = createOrder(successor, "undated waiting filter control", 1000);
      const recordFollowUp = (workOrderId: string, due: string | null, waiting: "owner" | null) => command(successor,
        `record_operational_follow_up(${org},'work_order',${quote(workOrderId)},0,${quote(randomUUID())},
          ${quote(nextStaff.membershipId)},${due ? quote(due) : "null"},${waiting ? quote(waiting) : "null"})`);
      expect(recordFollowUp(overdue.workOrderId, dueOn, null)).toMatchObject({ revision: 1, dueOn, waitingReason: null });
      expect(recordFollowUp(undated.workOrderId, null, "owner")).toMatchObject({ revision: 1, dueOn: null, waitingReason: "owner" });

      const exactCasePath = ({ workOrderId, requestId }: { workOrderId: string; requestId: string }) =>
        `/app/maintenance/${requestId}?workOrder=${workOrderId}#follow-up-${workOrderId}`;
      const workOrderIds = [repair.workOrderId, overdue.workOrderId, undated.workOrderId].map(quote).join(",");
      const readFootprint = () => read(`select jsonb_build_object(
        'followUps',(select jsonb_agg(to_jsonb(f) order by f.work_order_id) from private.operational_follow_ups f
          where f.organization_id=${org} and f.work_order_id in (${workOrderIds})),
        'audits',(select jsonb_agg(a.id order by a.id) from audit.audit_events a where a.organization_id=${org}
          and a.resource_id in (${workOrderIds}) and a.action_code='operational_follow_up.recorded'),
        'outbox',(select jsonb_agg(e.id order by e.id) from private.outbox_events e where e.organization_id=${org}
          and e.aggregate_id in (${workOrderIds}) and e.event_type='operational_follow_up.recorded'));`);
      const beforeReads = readFootprint();
      const futureCase = nextPage.locator(`a[href="${exactFollowUpPath}"]`);
      const overdueCase = nextPage.locator(`a[href="${exactCasePath(overdue)}"]`);
      const undatedPath = exactCasePath(undated);
      const undatedCase = nextPage.locator(`a[href="${undatedPath}"]`);
      const filters = nextPage.getByRole("navigation", { name: "Queue filters", exact: true });
      const allLink = filters.getByRole("link", { name: "All open", exact: true });
      const overdueLink = filters.getByRole("link", { name: "Overdue", exact: true });
      const waitingLink = filters.getByRole("link", { name: "Waiting", exact: true });
      const waitingPath = `${followUpsPath}?view=waiting`;
      const overduePath = `${followUpsPath}?view=overdue`;

      await nextPage.goto(followUpsPath);
      await expect(allLink).toHaveAttribute("aria-current", "page");
      await expect(nextPage.getByRole("heading", { name: "3 open cases", exact: true })).toBeVisible();
      await expect(futureCase).toBeVisible();
      await expect(overdueCase).toBeVisible();
      await expect(undatedCase).toBeVisible();

      await expect(overdueLink).toHaveAttribute("href", overduePath);
      await overdueLink.click();
      await expect(nextPage).toHaveURL(new URL(overduePath, baseURL).href);
      await expect(overdueLink).toHaveAttribute("aria-current", "page");
      await expect(nextPage.getByRole("heading", { name: "1 overdue case", exact: true })).toBeVisible();
      await expect(overdueCase.locator(`time[datetime="${dueOn}"]`)).toHaveText(`Overdue · ${dueOn}`);
      await expect(futureCase).toHaveCount(0);
      await expect(undatedCase).toHaveCount(0);

      await expect(waitingLink).toHaveAttribute("href", waitingPath);
      await waitingLink.click();
      await expect(nextPage).toHaveURL(new URL(waitingPath, baseURL).href);
      await expect(waitingLink).toHaveAttribute("aria-current", "page");
      const waitingCount = nextPage.getByRole("heading", { name: "2 waiting cases", exact: true });
      await expect(waitingCount).toBeVisible();
      await expect(futureCase).toContainText("Waiting for vendor");
      await expect(undatedCase).toContainText("Waiting for owner");
      await expect(undatedCase).toContainText("Follow-up date needed");
      await expect(undatedCase.locator("time")).toHaveCount(0);
      await expect(overdueCase).toHaveCount(0);

      const waitingCursor = (workOrderId: string, due: string) => `${followUpsPath}?${new URLSearchParams({
        view: "waiting", afterView: "waiting", kind: "work_order", id: workOrderId, due,
      })}`;
      await nextPage.goto(waitingCursor(repair.workOrderId, revisedDueOn));
      await expect(waitingLink).toHaveAttribute("aria-current", "page");
      await expect(waitingCount).toBeVisible();
      await expect(futureCase).toHaveCount(0);
      await expect(undatedCase).toBeVisible();
      await expect(nextPage.getByRole("link", { name: "First page", exact: true })).toHaveAttribute("href", waitingPath);

      await nextPage.goto(waitingCursor(overdue.workOrderId, dueOn));
      await expect(waitingLink).toHaveAttribute("aria-current", "page");
      await expect(nextPage.getByText("This page link is invalid or no longer available.", { exact: false })).toBeVisible();
      await expect(overdueCase).toHaveCount(0);
      await expect(futureCase).toHaveCount(0);
      await expect(undatedCase).toHaveCount(0);
      const recover = nextPage.getByRole("link", { name: "Start at the first page", exact: true });
      await expect(recover).toHaveAttribute("href", waitingPath);
      await recover.click();
      await expect(nextPage).toHaveURL(new URL(waitingPath, baseURL).href);
      await expect(waitingCount).toBeVisible();
      await undatedCase.click();
      await expect(nextPage).toHaveURL(new URL(undatedPath, baseURL).href);
      const exactPanel = nextPage.locator(`#follow-up-${undated.workOrderId}`);
      await expect(exactPanel.getByLabel("Follow-up date")).toHaveValue("");
      await expect(exactPanel.getByLabel("Waiting for", { exact: true })).toHaveValue("owner");
      expect(readFootprint()).toEqual(beforeReads);
      await testInfo.attach("follow-up-filter-qualification", { contentType: "application/json", body: JSON.stringify({
        allOpen: 3, overdue: 1, waiting: 2, undatedCase: undated.workOrderId, exactCasePath: undatedPath,
        waitingContinuationAccepted: true, filteredAnchorDenied: true, recoveredWaitingFirstPage: true, readSideEffects: false,
      }) });
    });

    const events = visitEvents();
    expect(events.map(({ action, actor_user_id }) => [action, actor_user_id])).toEqual([
      ["no_show", predecessor.id], ["reschedule", predecessor.id], ["parts_delay", predecessor.id], ["resume_after_parts", successor.id],
    ]);
    expect(events[0].previous_start).toBe(previousWindow.scheduled_start);
    expect(events[0].previous_end).toBe(previousWindow.scheduled_end);
    expect(Date.parse(events[1].scheduled_start)).toBe(Date.parse(`${window.start}:00Z`));
    expect(Date.parse(events[1].scheduled_end)).toBe(Date.parse(`${window.end}:00Z`));
    expect(approvals()).toEqual(pendingApprovals);
    expect(read(`select to_json(count(*)) from public.journal_transactions where organization_id=${org};`)).toBe(0);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});

test("a scoped operator pages live and closed conversations without losing notifications", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3128");
  const fixture = await prepareLocalMaintenance();
  const { admin, predecessor, resident, password, org, property, separateProperty, episode, sql, command, read } = fixture;
  const inbox = "/app/messages";
  const liveCount = 102;
  const closedCount = 3;
  const prefix = "Paging fixture";
  const joined = seedOperatorResidentDirectoryTenancies(fixture, property, liveCount + closedCount + 1, prefix);
  const [other] = seedOperatorResidentDirectoryTenancies(fixture, quote(separateProperty), 1, "Outside inbox scope");
  const seeded = joined.map(({ tenancyId }, index) => ({
    id: randomUUID(), tenancyId, property, subject: `${prefix} thread ${index + 1}`,
    status: index < liveCount ? "open" : index < liveCount + closedCount ? "closed" : "archived",
  }));
  const outside = { id: randomUUID(), tenancyId: other.tenancyId, property: quote(separateProperty),
    subject: "Outside inbox scope", status: "open" };
  const tiedAt = "date_trunc('day',now())-interval '8 days'+interval '123456 microseconds'";
  const closedBody = "Historical fixture reply preserved in the closed conversation.";
  const historical = seeded[liveCount + closedCount - 1];
  sql(`begin;
    insert into public.conversations(id,organization_id,property_id,tenancy_id,subject,conversation_type,status,created_at,updated_at)
    values ${[...seeded, outside].map((row) => `(${quote(row.id)},${org},${row.property},${quote(row.tenancyId)},${quote(row.subject)},
      'operator_resident',${quote(row.status)},now()-interval '20 days',${tiedAt})`).join(",")};
    insert into public.messages(organization_id,conversation_id,sender_user_id,sender_type,body_text,sent_at)
    values (${org},${quote(historical.id)},${quote(admin.id)},'member',${quote(closedBody)},${tiedAt});
    commit;`);

  // Send one ordinary resident message to obtain the canonical notification and exact thread anchor.
  const original = read<string>(`select to_json(c.id) from public.conversations c
    where c.organization_id=${org} and c.tenancy_id=${quote(episode.tenancyId)} and c.conversation_type='operator_resident';`);
  const notificationBody = "Fixture resident sent an ordinary message to the scoped operator.";
  const sent = command(resident, `send_conversation_message(${quote(original)},${quote(notificationBody)},${quote(randomUUID())})`) as {
    conversationId: string; messageId: string; bodyText: string;
  };
  expect(sent).toMatchObject({ conversationId: original, bodyText: notificationBody });
  expect(sent.messageId).toMatch(/^[0-9a-f-]{36}$/);

  type Row = { id: string; updatedAt: string; status: "open" | "closed" };
  const scoped = read<Row[]>(`select jsonb_agg(jsonb_build_object('id',c.id,'updatedAt',c.updated_at,'status',c.status)
    order by c.updated_at desc,c.id) from public.conversations c where c.organization_id=${org} and c.property_id=${property}
      and c.conversation_type='operator_resident' and c.status in ('open','closed');`);
  const open = scoped.filter(({ status }) => status === "open");
  const closed = scoped.filter(({ status }) => status === "closed");
  expect(open).toHaveLength(103);
  expect(closed).toHaveLength(3);
  expect(open[0].id).toBe(original);
  expect(new Set(open.slice(1).map(({ updatedAt }) => updatedAt)).size).toBe(1);

  const footprint = () => read<Record<string, number | string>>(`begin read only; select jsonb_build_object(
    'conversations',(select md5(string_agg(to_jsonb(c)::text,',' order by c.id)) from public.conversations c where c.organization_id=${org}),
    'messages',(select md5(string_agg(to_jsonb(m)::text,',' order by m.id)) from public.messages m where m.organization_id=${org}),
    'notifications',(select md5(string_agg(to_jsonb(j)::text,',' order by j.id)) from private.notification_jobs j where j.organization_id=${org}),
    'audits',(select count(*) from audit.audit_events a where a.organization_id=${org}),
    'outbox',(select count(*) from private.outbox_events e where e.organization_id=${org}),
    'journals',(select count(*) from public.journal_transactions j where j.organization_id=${org})); commit;`);
  const before = footprint();

  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, predecessor.email, password, inbox);
  await expect(page.getByRole("heading", { name: "Messages", exact: true })).toBeVisible();
  await expect(page.getByText("Showing 30 of 106 conversations", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Follow-up queue", exact: true })).toHaveAttribute("href", "/app/follow-ups");
  const threadLinks = page.locator(`a[href^="${inbox}/"]`);
  const hrefs = async () => threadLinks.evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  const exactPath = (id: string) => `${inbox}/${id}`;
  expect(await hrefs()).toEqual(scoped.slice(0, 30).map(({ id }) => exactPath(id)));

  const openPageSizes: number[] = [];
  await test.step("walk every open page across tied update times", async () => {
    await page.getByRole("link", { name: "Open", exact: true }).click();
    const seen: Array<string | null> = [];
    for (let offset = 0; offset < open.length; offset += 30) {
      const expected = open.slice(offset, offset + 30);
      await expect(page.getByText(`Showing ${expected.length} of 103 conversations`, { exact: true })).toBeVisible();
      await expect(threadLinks).toHaveCount(expected.length);
      const links = await hrefs();
      expect(links).toEqual(expected.map(({ id }) => exactPath(id)));
      openPageSizes.push(links.length);
      seen.push(...links);
      const next = page.getByRole("link", { name: "Next page", exact: true });
      if (offset + expected.length === open.length) {
        await expect(next).toHaveCount(0);
      } else {
        const href = await next.getAttribute("href");
        expect(href).not.toBeNull();
        const nextUrl = new URL(href!, baseURL);
        expect(nextUrl.pathname).toBe(inbox);
        expect(nextUrl.searchParams.get("view")).toBe("open");
        expect(nextUrl.searchParams.get("after")).toBe(`open.${expected.at(-1)!.id}`);
        expect(nextUrl.searchParams.get("afterAt")).toBe(expected.at(-1)!.updatedAt);
        await next.click();
        await expect(page).toHaveURL(nextUrl.href);
      }
    }
    expect(openPageSizes).toEqual([30, 30, 30, 13]);
    expect(new Set(seen).size).toBe(open.length);
  });

  await test.step("deny an exact out-of-scope cursor and open only closed history", async () => {
    const outsideUpdatedAt = read<string>(`select to_json(c.updated_at) from public.conversations c
      where c.organization_id=${org} and c.property_id=${outside.property} and c.id=${quote(outside.id)};`);
    const query = new URLSearchParams({ view: "open", after: `open.${outside.id}`, afterAt: outsideUpdatedAt });
    await page.goto(`${inbox}?${query}`);
    await expect(page.getByText("This page link is invalid or no longer available.", { exact: false })).toBeVisible();
    await expect(threadLinks).toHaveCount(0);
    await expect(page.getByText(/Showing \d+ of \d+ conversations/)).toHaveCount(0);
    await page.getByRole("link", { name: "Start at the first page", exact: true }).click();
    await expect(page.getByText("Showing 30 of 103 conversations", { exact: true })).toBeVisible();

    await page.getByRole("link", { name: "History", exact: true }).click();
    await expect(page.getByText("Showing 3 of 3 conversations", { exact: true })).toBeVisible();
    expect(await hrefs()).toEqual(closed.map(({ id }) => exactPath(id)));
    await expect(page.getByRole("link", { name: "Next page", exact: true })).toHaveCount(0);
    await page.locator(`a[href="${exactPath(historical.id)}"]`).click();
    await expect(page).toHaveURL(exactPath(historical.id));
    await expect(page.getByText(closedBody, { exact: true })).toBeVisible();
    await expect(page.getByPlaceholder("This conversation is closed.")).toBeDisabled();
    await page.getByRole("link", { name: "Messages", exact: true }).last().click();
    await expect(page).toHaveURL(inbox);
  });

  await test.step("retain canonical notification navigation to the exact scoped message", async () => {
    const enableNotifications = page.getByRole("link", { name: "Message notifications", exact: true });
    await expect(enableNotifications).toHaveAttribute("href", `${inbox}?view=notifications`);
    await enableNotifications.click();
    const notices = page.getByRole("list", { name: "Received message notifications" });
    const anchor = `message-${sent.messageId}`;
    const exactNotice = notices.locator(`a[href="${exactPath(original)}#${anchor}"]`);
    await expect(exactNotice).toHaveCount(1);
    await expect(notices.getByText(notificationBody, { exact: true })).toHaveCount(0);
    await exactNotice.click();
    await expect(page).toHaveURL(`${exactPath(original)}#${anchor}`);
    await expect(page.locator(`#${anchor}`).getByText(notificationBody, { exact: true })).toBeVisible();
    expect(footprint()).toEqual(before);
  });

  await testInfo.attach("operator-message-inbox-pagination", {
    contentType: "application/json",
    body: JSON.stringify({ openTotal: open.length, openPageSizes, allTotal: scoped.length, historyTotal: closed.length,
      tiedAcrossPages: true, offPropertyCursorDenied: true, exactClosedThread: true, notificationAnchorPreserved: true, readOnly: true }),
  });
});

test("a scoped operator recovers an older replaced work order without changing its history", async ({ page, browser, baseURL }, testInfo) => {
  expect(baseURL).toBe("http://127.0.0.1:3128");
  const { predecessor, successor, password, org, createOrder, transition, command, actor, read } = await prepareLocalMaintenance();
  const repair = createOrder(predecessor, "work order history", 140000);
  const request = quote(repair.requestId);
  const original = quote(repair.workOrderId);
  const currentPath = `/app/maintenance/${repair.requestId}`;
  const historyPath = `${currentPath}/work-orders`;
  const originalPath = `${historyPath}/${repair.workOrderId}`;
  const followUpPath = `${currentPath}?workOrder=${repair.workOrderId}#follow-up-${repair.workOrderId}`;
  const visitReason = "The original fixture vendor missed the inspection window.";
  const cancelReason = "Original fixture work order replaced after the missed visit.";
  const accepted = transition(predecessor, repair.workOrderId, 1, "accept");
  const scheduled = transition(predecessor, repair.workOrderId, accepted.version, "schedule");
  const visit = command(predecessor, `record_work_order_visit_change(${org},${original},${scheduled.version},
    ${quote(randomUUID())},'no_show',${quote(visitReason)},null,null)`, "aal1");
  expect(visit).toMatchObject({ status: "accepted", replayed: false });

  await signIn(page, predecessor.email, password, "/app/follow-ups");
  const currentOriginal = page.getByRole("heading", { name: `Work order ${repair.publicReference}`, exact: true });
  const queuedOriginal = page.locator(`a[href="${followUpPath}"]`);
  await expect(queuedOriginal).toBeVisible();
  const capturedFollowUpHref = await queuedOriginal.getAttribute("href");
  expect(capturedFollowUpHref).toBe(followUpPath);
  await queuedOriginal.click();
  await expect(page).toHaveURL(new URL(followUpPath, baseURL).href);
  await expect(page.locator(`#follow-up-${repair.workOrderId}`)).toBeVisible();
  await expect(currentOriginal).toBeVisible();

  await page.goto(currentPath);
  await expect(currentOriginal).toBeVisible();
  await page.getByRole("button", { name: "Cancel this work order", exact: true }).click();
  await page.getByLabel("Cancellation reason", { exact: true }).fill(cancelReason);
  const canceled = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === `/api/v1/work-orders/${repair.workOrderId}/transitions`);
  await page.getByRole("button", { name: "Confirm cancellation", exact: true }).click();
  const cancellation = await canceled;
  expect(cancellation.status()).toBe(200);
  expect(await cancellation.json()).toMatchObject({ workOrderId: repair.workOrderId, status: "canceled", version: visit.version + 1 });
  await expect(page.getByRole("button", { name: "Create work order", exact: true })).toBeVisible();

  // Create just enough newer terminal orders to put the original on the second page.
  // Use existing commands under the same scoped actor for all of the padding in one round trip.
  actor(predecessor, `do $history_fixture$
    declare padding_order uuid;
    begin
      for number in 1..25 loop
        padding_order := (public.create_and_assign_work_order(${org},${request},null,
          'History paging fixture '||number,null,null,null,null,false,null,gen_random_uuid()::text)->>'workOrderId')::uuid;
        perform public.transition_work_order(padding_order,1,'cancel','History fixture padding',null,null,null,null,null,gen_random_uuid()::text);
      end loop;
    end;
  $history_fixture$;`, "aal1");

  await page.getByLabel("Scope of work", { exact: true }).fill("Replacement fixture repair");
  const replaced = page.waitForResponse((response) => response.request().method() === "POST"
    && new URL(response.url()).pathname === "/api/v1/work-orders");
  await page.getByRole("button", { name: "Create work order", exact: true }).click();
  const replacementResponse = await replaced;
  expect(replacementResponse.status()).toBe(201);
  const replacement = await replacementResponse.json() as { workOrderId: string; publicReference: string };
  expect(replacement.workOrderId).not.toBe(repair.workOrderId);
  const replacementHeading = page.getByRole("heading", { name: `Work order ${replacement.publicReference}`, exact: true });
  await expect(replacementHeading).toBeVisible();
  await expect(currentOriginal).toHaveCount(0);
  await expect(page.getByText(cancelReason, { exact: true })).toHaveCount(0);
  await expect(page.getByText(visitReason, { exact: true })).toHaveCount(0);

  const approvals = read<{ id: string; status: string }[]>(`select jsonb_agg(jsonb_build_object('id',id,'status',status) order by id)
    from public.owner_approval_requests where organization_id=${org} and work_order_id=${original};`);
  expect(approvals.map(({ status }) => status)).toEqual(["canceled", "canceled"]);
  const footprint = () => read<Record<string, unknown>>(`begin read only; select jsonb_build_object(
    'request',(select to_jsonb(r) from public.maintenance_requests r where r.organization_id=${org} and r.id=${request}),
    'orders',(select md5(string_agg(to_jsonb(w)::text,',' order by w.id)) from public.work_orders w
      where w.organization_id=${org} and w.maintenance_request_id=${request}),
    'visits',(select jsonb_agg(to_jsonb(v) order by v.id) from private.work_order_visit_events v where v.organization_id=${org}),
    'approvals',(select jsonb_agg(to_jsonb(a) order by a.id) from public.owner_approval_requests a where a.organization_id=${org}),
    'audits',(select md5(string_agg(to_jsonb(a)::text,',' order by a.id)) from audit.audit_events a where a.organization_id=${org}),
    'outbox',(select md5(string_agg(to_jsonb(e)::text,',' order by e.id)) from private.outbox_events e where e.organization_id=${org}),
    'journals',(select count(*) from public.journal_transactions j where j.organization_id=${org})); commit;`);
  const before = footprint();
  expect(before.visits).toEqual([expect.objectContaining({ id: visit.eventId, action: "no_show", work_order_id: repair.workOrderId })]);
  expect(before.journals).toBe(0);
  const originalCancellationAuditCount = read<number>(`select count(*) from audit.audit_events where organization_id=${org}
    and action_code='work_order.status_changed' and resource_type='work_order' and resource_id=${original}
    and after_data->>'transition'='cancel' and after_data->>'status'='canceled';`);
  expect(originalCancellationAuditCount).toBe(1);

  await test.step("reopen the original saved follow-up after its replacement", async () => {
    await page.goto(capturedFollowUpHref!);
    await expect(page).toHaveURL((url) => url.pathname === originalPath && !url.search);
    await expect(currentOriginal).toBeVisible();
    await expect(page.getByText(cancelReason, { exact: true })).toBeVisible();
    await expect(replacementHeading).toHaveCount(0);
    await expect(page.getByRole("complementary", { name: "Maintenance actions" })).toHaveCount(0);
    expect(footprint()).toEqual(before);

    await page.goto(currentPath);
    await expect(replacementHeading).toBeVisible();
  });

  const historyLink = page.getByRole("link", { name: "Work order history", exact: true });
  await expect(historyLink).toHaveAttribute("href", historyPath);
  await historyLink.click();
  await expect(page).toHaveURL(historyPath);
  await expect(page.getByRole("heading", { name: "Work order history", exact: true })).toBeVisible();
  await expect(page.getByText("Showing 25 of 26 historical work orders.", { exact: true })).toBeVisible();
  const historicalOrders = page.getByRole("list", { name: "Historical work orders" });
  const historicLink = historicalOrders.getByRole("link", { name: repair.publicReference, exact: true });
  await expect(historicalOrders.getByRole("listitem")).toHaveCount(25);
  await expect(historicalOrders.getByRole("link", { name: replacement.publicReference, exact: true })).toHaveCount(0);
  await expect(historicLink).toHaveCount(0);
  const nextPage = page.getByRole("link", { name: "Next page", exact: true });
  const nextHref = await nextPage.getAttribute("href");
  expect(nextHref).toBeTruthy();
  const nextUrl = new URL(nextHref!, baseURL);
  expect(nextUrl.pathname).toBe(historyPath);
  expect(nextUrl.searchParams.get("after")).toMatch(/^work-orders\.[0-9a-f-]{36}$/);
  await nextPage.click();
  await expect(page).toHaveURL(nextUrl.href);
  await expect(page.getByText("Showing 1 of 26 historical work orders.", { exact: true })).toBeVisible();
  await expect(historicalOrders.getByRole("listitem")).toHaveCount(1);
  await expect(historicalOrders.getByText("Canceled", { exact: true })).toBeVisible();
  await expect(nextPage).toHaveCount(0);
  await expect(historicLink).toHaveAttribute("href", originalPath);
  await historicLink.click();
  await expect(page).toHaveURL(originalPath);
  await expect(currentOriginal).toBeVisible();
  await expect(replacementHeading).toHaveCount(0);
  await expect(page.getByText(cancelReason, { exact: true })).toBeVisible();
  await expect(page.getByRole("list", { name: "Recorded work-order visits" }).getByText(visitReason, { exact: true })).toBeVisible();
  const approvalRecords = page.getByRole("list", { name: "Approval records" });
  await expect(approvalRecords.getByRole("listitem")).toHaveCount(2);
  for (const { id } of approvals) await expect(approvalRecords.locator(`a[href="/app/owner-approvals/${id}"]`)).toBeVisible();
  await expect(approvalRecords.getByText("canceled", { exact: true })).toHaveCount(2);
  await expect(page.getByRole("button", { name: /Cancel this work order|Create work order|Record visit update|Mark started/i })).toHaveCount(0);

  await test.step("open the exact historical order through its approval and ordinary search", async () => {
    const approvalPath = `/app/owner-approvals/${approvals[0].id}`;
    await approvalRecords.locator(`a[href="${approvalPath}"]`).click();
    await expect(page).toHaveURL(approvalPath);
    await expect(page.getByRole("heading", { name: `Approval for ${repair.publicReference}`, exact: true })).toBeVisible();
    const approvalLink = page.getByRole("link", { name: "Open historical work order", exact: true });
    await expect(approvalLink).toHaveAttribute("href", originalPath);
    await approvalLink.click();
    await expect(page).toHaveURL(originalPath);
    await expect(page.getByText(cancelReason, { exact: true })).toBeVisible();

    await page.goto("/app/search");
    const searchForm = page.getByRole("main").getByRole("search");
    async function search(reference: string) {
      await searchForm.getByRole("searchbox", { name: "Search your workspace" }).fill(reference);
      await searchForm.getByRole("button", { name: "Search", exact: true }).click();
      const results = page.getByRole("region", { name: "Search results" });
      await expect(results.getByRole("heading", { name: `Results for “${reference}”`, exact: true })).toBeVisible();
      return results.getByRole("link", { name: new RegExp(reference) });
    }
    await expect(await search(replacement.publicReference)).toHaveAttribute("href", currentPath);
    const originalResult = await search(repair.publicReference);
    await expect(originalResult).toHaveAttribute("href", originalPath);
    await originalResult.click();
    await expect(page).toHaveURL(originalPath);
    await expect(currentOriginal).toBeVisible();
    await expect(replacementHeading).toHaveCount(0);
    await expect(page.getByText(cancelReason, { exact: true })).toBeVisible();
  });

  await expect(historyLink).toHaveAttribute("href", historyPath);
  await historyLink.click();
  await expect(page).toHaveURL(historyPath);

  await page.goto(`${historyPath}?after=work-orders.${replacement.workOrderId}`);
  await expect(page.getByText("This work order history page is unavailable", { exact: true })).toBeVisible();
  await expect(historicalOrders).toHaveCount(0);
  await page.getByRole("link", { name: "Start from the first page", exact: true }).click();
  await expect(page).toHaveURL(historyPath);
  await expect(historicalOrders.getByRole("listitem")).toHaveCount(25);

  const baseOrderCount = (who: typeof predecessor) => Number(actor(who, `select count(*) from public.work_orders
    where organization_id=${org} and id=${original};`, "aal1"));
  expect(baseOrderCount(predecessor)).toBe(1);
  expect(baseOrderCount(successor)).toBe(0);
  const outsider = await browser.newContext({ baseURL });
  try {
    const denied = await outsider.newPage();
    await signIn(denied, successor.email, password, "/app/maintenance");
    for (const path of [historyPath, nextUrl.href, originalPath, capturedFollowUpHref!]) {
      await denied.goto(path);
      await expect(denied.getByRole("heading", { name: "Work order history", exact: true })).toHaveCount(0);
      await expect(denied.getByRole("heading", { name: `Work order ${repair.publicReference}`, exact: true })).toHaveCount(0);
      await expect(denied.getByText(cancelReason, { exact: true })).toHaveCount(0);
      await expect(denied.getByText(visitReason, { exact: true })).toHaveCount(0);
      await expect(denied.getByRole("heading", { name: `Work order ${replacement.publicReference}`, exact: true })).toHaveCount(0);
      await expect(denied.getByRole("complementary", { name: "Maintenance actions" })).toHaveCount(0);
    }
  } finally {
    await outsider.close();
  }
  expect(footprint()).toEqual(before);

  await testInfo.attach("work-order-history-readback", { contentType: "application/json", body: JSON.stringify({
    pageSizes: [25, 1], maintenanceRequestId: repair.requestId, originalWorkOrderId: repair.workOrderId, replacementWorkOrderId: replacement.workOrderId,
    originalVisitCount: 1, canceledOriginalApprovals: approvals.length, crossPropertyReadDenied: true, historyReadOnly: true,
    exactApprovalAndSearchLinks: true, activeSearchLinkPreserved: true,
    capturedFollowUpHref, capturedFollowUpRestoredExact: true, originalCancellationAuditCount, crossPropertyFollowUpDenied: true,
  }) });
});
