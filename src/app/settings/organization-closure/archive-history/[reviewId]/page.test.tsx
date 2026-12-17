import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceArchiveReadinessPage from "./page";

const { read } = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("@/lib/data/workspace-archive-review", () => ({ getWorkspaceArchiveReviewReadiness: read }));
vi.mock("../../archive-review-action", () => ({ saveWorkspaceArchiveReviewAction: vi.fn() }));

const [reviewId, caseId, exportId] = Array.from({ length: 3 },
  (_, index) => `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
const checkedAt = "2026-12-03T08:10:00+00:00";
const path = "/settings/organization-closure/archive-history";
const open = () => WorkspaceArchiveReadinessPage({ params: Promise.resolve({ reviewId }) });
afterEach(() => { cleanup(); read.mockReset(); });

it("shows historical version, manifest, and recorded counts without current actions or missing-check guesses", async () => {
  read.mockResolvedValueOnce({
    mode: "ready", workspaceName: "Selected workspace", reviewId, caseId, caseVersion: 2, intakeVersion: 1, exportId,
    manifestSha256: "a".repeat(64), readiness: { checkedAt, counts: { openCharges: 4, pendingPayments: 0 } },
  });
  const { container } = render(await open());
  expect(read).toHaveBeenCalledExactlyOnceWith(reviewId);
  expect(screen.getByRole("heading", { name: `crecy-portfolio-${exportId}.zip` })).toBeVisible();
  expect(screen.getByText("Readiness version 2 · Intake pause version 1")).toBeVisible();
  expect(screen.getByText(`Closure case ${caseId}`)).toBeVisible();
  expect(container.querySelector("time")).toHaveAttribute("datetime", checkedAt);
  expect(screen.getByText("Open or partially paid charges").nextElementSibling).toHaveTextContent("4");
  expect(screen.getByText("Pending payments").nextElementSibling).toHaveTextContent("0");
  expect(screen.getByText("Scheduled tenancies").nextElementSibling).toHaveTextContent("Not recorded");
  expect(screen.queryByRole("button", { name: /record|resume|close/i })).toBeNull();
});

it("carries only the exact receipt path through MFA", async () => {
  read.mockResolvedValueOnce({ mode: "mfa" });
  render(await open());
  expect(screen.getByRole("link", { name: "Continue to security check" }))
    .toHaveAttribute("href", `/settings/security/mfa?returnTo=${encodeURIComponent(`${path}/${reviewId}`)}`);
  expect(screen.queryByText(caseId)).toBeNull();
});

it("rejects malformed and missing exact references without rendering a current result", async () => {
  await expect(WorkspaceArchiveReadinessPage({ params: Promise.resolve({ reviewId: "other" }) })).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
  expect(read).not.toHaveBeenCalled();
  read.mockResolvedValueOnce({ mode: "missing" });
  await expect(open()).rejects.toThrow("NEXT_HTTP_ERROR_FALLBACK;404");
});
