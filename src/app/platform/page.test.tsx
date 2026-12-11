import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BusinessOverview } from "@/lib/data/platform-business";
import { RUNTIME_JOB_FRESHNESS_MINUTES, type RuntimeReadyQueue, type ScheduledEmailQueue } from "@/lib/runtime/health";
import PlatformOverviewPage from "./page";

const { getBusinessOverview } = vi.hoisted(() => ({ getBusinessOverview: vi.fn() }));
vi.mock("@/lib/data/platform-business", () => ({ getBusinessOverview }));
afterEach(cleanup);

const emptyReady: RuntimeReadyQueue = { readyCount: 0, oldestReadyAt: null };
const emptyEmail: ScheduledEmailQueue = { ...emptyReady, failedCount: 0 };

function readyOverview(restrictedEvidenceScans?: RuntimeReadyQueue, scheduledEmail?: ScheduledEmailQueue): BusinessOverview {
  const generatedAt = "2026-12-10T12:00:00Z";
  return {
    generatedAt,
    customers: { total: 0, byStatus: {}, newLast7Days: 0, newLast30Days: 0 },
    plans: { mix: [], trialsEndingSoon: [] },
    portfolio: { properties: 0, units: 0, activeTenancies: 0, activeStaff: 0 },
    money: { chargesByStatus: {}, paymentsByStatus: {}, billedMinorByCurrency: {},
      collectedMinorByCurrency: {}, outstandingMinorByCurrency: {} },
    operations: {
      notificationJobsByStatus: {}, documentsQuarantined: 0, documentsRejected: 0, chargeRunsByState: {},
      lastCompletedChargeRunAt: null, openSupportSessions: 0,
      runtime: {
        heartbeats: Object.fromEntries(Object.keys(RUNTIME_JOB_FRESHNESS_MINUTES).map((job) => [job,
          { finishedAt: "2026-12-10T11:58:00Z", status: 200 }])),
        oldestDueNotificationAt: null, oldestDueScanAt: null, restrictedEvidenceScans, scheduledEmail,
      },
    },
  };
}

it("flags aged restricted evidence while all scheduler ticks are fresh", async () => {
  getBusinessOverview.mockResolvedValue({ mode: "ready", overview: readyOverview({
    readyCount: 2, oldestReadyAt: "2026-12-10T11:30:00Z",
  }) });
  render(await PlatformOverviewPage());

  expect(screen.getByText("Needs attention")).toBeVisible();
  const metric = screen.getByText("Restricted evidence ready for a worker").parentElement!;
  expect(within(metric).getByText("2")).toBeVisible();
  expect(within(metric).getByText(/Oldest ready since/)).toBeVisible();
});

it("distinguishes older runtime observations from measured empty queues", async () => {
  getBusinessOverview.mockResolvedValueOnce({ mode: "ready", overview: readyOverview() })
    .mockResolvedValueOnce({ mode: "ready", overview: readyOverview(emptyReady, emptyEmail) });
  const page = render(await PlatformOverviewPage());
  const metric = (label: string) => within(screen.getByText(label).parentElement!);
  expect(screen.getByText("Runtime observations incomplete")).toBeVisible();
  expect(metric("Restricted evidence ready for a worker").getByText("Unavailable")).toBeVisible();
  expect(metric("Mail job failures").getByText("Unavailable")).toBeVisible();

  page.rerender(await PlatformOverviewPage());
  expect(screen.queryByText("Runtime observations incomplete")).not.toBeInTheDocument();
  expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
  expect(metric("Restricted evidence ready for a worker").getByText("0")).toBeVisible();
  expect(metric("Mail job failures").getByText("0")).toBeVisible();
});

it("does not treat old non-email work or failures as pressure on the scheduled email worker", async () => {
  const overview = readyOverview(emptyReady, emptyEmail);
  overview.operations.notificationJobsByStatus = { queued: 10, dead_letter: 4, failed: 2 };
  overview.operations.runtime!.oldestDueNotificationAt = "2026-12-10T06:00:00Z";
  getBusinessOverview.mockResolvedValue({ mode: "ready", overview });
  render(await PlatformOverviewPage());

  const metric = within(screen.getByText("Mail job failures").parentElement!);
  expect(metric.getByText("0")).toBeVisible();
  expect(metric.getByText("0 ready for the email worker")).toBeVisible();
  expect(screen.queryByText(/Ready email has been waiting/)).not.toBeInTheDocument();
  expect(screen.queryByText("Needs attention")).not.toBeInTheDocument();
});

it.each([
  { readyCount: 1, oldestReadyAt: "2026-12-10T11:30:00Z", failedCount: 0 },
  { ...emptyEmail, failedCount: 2 },
])("flags aged or failed scheduled email with healthy scheduler heartbeats", async (email) => {
  getBusinessOverview.mockResolvedValue({ mode: "ready", overview: readyOverview(emptyReady, email) });
  render(await PlatformOverviewPage());

  const metric = within(screen.getByText("Mail job failures").parentElement!);
  expect(metric.getByText(String(email.failedCount))).toBeVisible();
  expect(screen.getByText("Needs attention")).toBeVisible();
  if (email.readyCount) expect(metric.getByText(/Ready email has been waiting/)).toBeVisible();
});
