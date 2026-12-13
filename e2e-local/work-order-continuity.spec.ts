import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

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
    await expect(page.locator(`a[href="${operatorPath}"]`)).toHaveCount(0);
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
      await expect(nextPage.locator(`a[href="${operatorPath}"]`)).toHaveCount(0);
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
      const exactCase = nextPage.locator(`a[href="${operatorPath}"]`);
      await expect(exactCase).toContainText("Unassigned");
      await expect(exactCase).toContainText("Waiting for vendor");
      await expect(exactCase).toContainText(`Overdue · ${dueOn}`);
      expect(followUpFootprint()).toEqual(savedFollowUp);
      await exactCase.click();
      await expect(nextPage).toHaveURL(new RegExp(`${operatorPath}$`));
      await expect(nextPage.getByText("The previous assignee no longer has access. Choose a new assignee.")).toBeVisible();
      await expect(nextPage.getByLabel("Follow-up date")).toHaveValue(dueOn);
      await nextPage.getByLabel("Responsible teammate").selectOption(nextStaff.membershipId);
      await nextPage.getByLabel("Follow-up date").fill(revisedDueOn);
      await nextPage.getByRole("button", { name: "Save follow-up", exact: true }).click();
      await expect.poll(followUp).toMatchObject({ revision: 2, assignee_membership_id: nextStaff.membershipId, due_on: revisedDueOn, waiting_reason: "vendor" });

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
      await expect(nextPage).toHaveURL(new RegExp(`${operatorPath}$`));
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
