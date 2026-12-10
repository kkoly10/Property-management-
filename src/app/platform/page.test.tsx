import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BusinessOverview } from "@/lib/data/platform-business";
import { RUNTIME_JOB_FRESHNESS_MINUTES, type RuntimeReadyQueue } from "@/lib/runtime/health";
import PlatformOverviewPage from "./page";

const { getBusinessOverview } = vi.hoisted(() => ({ getBusinessOverview: vi.fn() }));
vi.mock("@/lib/data/platform-business", () => ({ getBusinessOverview }));
afterEach(cleanup);

function readyOverview(restrictedEvidenceScans?: RuntimeReadyQueue): BusinessOverview {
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
        oldestDueNotificationAt: null, oldestDueScanAt: null, restrictedEvidenceScans,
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

it("distinguishes an older runtime response from a measured empty queue", async () => {
  getBusinessOverview.mockResolvedValueOnce({ mode: "ready", overview: readyOverview() })
    .mockResolvedValueOnce({ mode: "ready", overview: readyOverview({ readyCount: 0, oldestReadyAt: null }) });
  const page = render(await PlatformOverviewPage());
  expect(screen.getByText("Runtime observations incomplete")).toBeVisible();
  expect(screen.getByText("Unavailable")).toBeVisible();

  page.rerender(await PlatformOverviewPage());
  expect(screen.queryByText("Runtime observations incomplete")).not.toBeInTheDocument();
  expect(screen.queryByText("Unavailable")).not.toBeInTheDocument();
  const metric = screen.getByText("Restricted evidence ready for a worker").parentElement!;
  expect(within(metric).getByText("0")).toBeVisible();
});
