import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ArchiveReviewCard, archiveReviewHistoryPath } from "../archive-review-card";
import WorkspaceArchiveReviewHistoryPage from "./page";

const { history } = vi.hoisted(() => ({ history: vi.fn() }));
vi.mock("@/lib/data/workspace-archive-review", () => ({ getWorkspaceArchiveReviewHistory: history }));
vi.mock("../archive-review-action", () => ({ saveWorkspaceArchiveReviewAction: vi.fn() }));

const [organizationId, caseId, reviewId, exportId, generationAuditId, firstCursor, nextCursor] = Array.from({ length: 7 },
  (_, index) => `10000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
const context = { caseId, caseVersion: 2, intakeVersion: 1 };
const receipt = { ...context, reviewId, exportId, generationAuditId, manifestSha256: "a".repeat(64), recordedAt: "2026-12-04T07:00:00.000Z" };

afterEach(() => { cleanup(); history.mockReset(); });

it("links from the saved archive overview to its receipt history", () => {
  render(<ArchiveReviewCard review={{ organizationId, context: null, reviews: [receipt], candidates: [] }} />);
  expect(screen.getByRole("link", { name: "View archive review history" })).toHaveAttribute("href", archiveReviewHistoryPath);
  const readiness = screen.getByRole("link", { name: "View saved readiness for this archive" });
  expect(readiness).toHaveAttribute("href", `${archiveReviewHistoryPath}/${reviewId}`);
  expect(readiness).toHaveAccessibleDescription(`crecy-portfolio-${exportId}.zip`);
  expect(screen.getByText(`crecy-portfolio-${exportId}.zip`)).toBeVisible();
  expect(screen.getByText(/Earlier pause or review/)).toBeVisible();
});

it("renders the original checksum, current pause marker and bounded navigation", async () => {
  history.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", items: [receipt], context, nextId: nextCursor });
  render(await WorkspaceArchiveReviewHistoryPage({ searchParams: Promise.resolve({ before: firstCursor }) }));
  expect(history).toHaveBeenCalledExactlyOnceWith(firstCursor, false);
  expect(screen.getByText(/Current pause and review/)).toBeVisible();
  expect(screen.getByText(receipt.manifestSha256)).toBeVisible();
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", archiveReviewHistoryPath);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${archiveReviewHistoryPath}?before=${nextCursor}`);
  expect(screen.queryByRole("button", { name: "Record archive review" })).not.toBeInTheDocument();
});

it("carries the selected history page through MFA without displaying receipts first", async () => {
  history.mockResolvedValueOnce({ mode: "mfa" });
  render(await WorkspaceArchiveReviewHistoryPage({ searchParams: Promise.resolve({ before: firstCursor }) }));
  const returnTo = encodeURIComponent(`${archiveReviewHistoryPath}?before=${firstCursor}`);
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href", `/settings/security/mfa?returnTo=${returnTo}`);
  expect(screen.queryByText(receipt.manifestSha256)).not.toBeInTheDocument();
});

it("offers the first page when a receipt cursor is unavailable", async () => {
  history.mockResolvedValueOnce({ mode: "cursor_unavailable" });
  render(await WorkspaceArchiveReviewHistoryPage({ searchParams: Promise.resolve({ before: firstCursor }) }));
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", archiveReviewHistoryPath);
});

it.each([{ before: "" }, { before: "invalid" }, { before: [firstCursor, nextCursor] }])("recovers an invalid history cursor ($before)", async ({ before }) => {
  history.mockResolvedValueOnce({ mode: "cursor_unavailable" });
  render(await WorkspaceArchiveReviewHistoryPage({ searchParams: Promise.resolve({ before }) }));
  expect(history).toHaveBeenCalledExactlyOnceWith(null, true);
  expect(screen.getByText("This page is unavailable", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", archiveReviewHistoryPath);
  expect(screen.queryByText("No saved archive reviews.")).not.toBeInTheDocument();
});

it("keeps a malformed history link in recovery when returning from MFA", async () => {
  history.mockResolvedValueOnce({ mode: "mfa" });
  render(await WorkspaceArchiveReviewHistoryPage({ searchParams: Promise.resolve({ before: "invalid" }) }));
  const returnTo = encodeURIComponent(`${archiveReviewHistoryPath}?before=`);
  expect(screen.getByRole("link", { name: "Continue to security check" })).toHaveAttribute("href", `/settings/security/mfa?returnTo=${returnTo}`);
  expect(screen.queryByRole("link", { name: "First page" })).not.toBeInTheDocument();
});

it("opens the first page normally when no cursor was supplied", async () => {
  history.mockResolvedValueOnce({ mode: "ready", workspaceName: "Selected workspace", items: [receipt], context, nextId: null });
  render(await WorkspaceArchiveReviewHistoryPage({ searchParams: Promise.resolve({}) }));
  expect(history).toHaveBeenCalledExactlyOnceWith(null, false);
  expect(screen.getByText(receipt.manifestSha256)).toBeVisible();
  expect(screen.queryByRole("link", { name: "First page" })).not.toBeInTheDocument();
});
