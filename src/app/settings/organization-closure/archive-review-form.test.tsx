import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  record: vi.fn(), revalidate: vi.fn(),
  redirect: vi.fn(() => { throw new Error("Next.js redirect"); }),
}));
vi.mock("@/lib/data/workspace-archive-review", () => ({ recordWorkspaceArchiveReview: mocks.record }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));

import { saveWorkspaceArchiveReviewAction } from "./archive-review-action";
import { ArchiveReviewForm } from "./archive-review-form";

const [organizationId, caseId, generationAuditId, initialOperationId, refreshedOperationId] =
  Array.from({ length: 5 }, (_, index) => `50000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
const page = "/settings/organization-closure";
const manifestSha256 = "a".repeat(64);
const scope = { organizationId, caseId, caseVersion: 2, intakeVersion: 3 };
const archives = [{ generationAuditId, label: "crecy-portfolio-synthetic.zip" }];

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

it("holds the exact confirmed archive and operation key for an unconfirmed response", async () => {
  mocks.record.mockResolvedValue("unavailable");
  const view = render(<ArchiveReviewForm {...scope} initialOperationId={initialOperationId} archives={archives} />);
  const archive = screen.getByRole("combobox", { name: "Archive" });
  const checksum = screen.getByRole("textbox", { name: "Manifest SHA-256" });
  const confirmation = screen.getByRole("checkbox");
  fireEvent.change(archive, { target: { value: generationAuditId } });
  fireEvent.change(checksum, { target: { value: manifestSha256 } });
  fireEvent.click(confirmation);
  fireEvent.click(screen.getByRole("button", { name: "Record archive review" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("The review could not be confirmed.");
  expect(screen.getByRole("combobox", { name: "Archive" })).toHaveValue(generationAuditId);
  expect(screen.getByRole("textbox", { name: "Manifest SHA-256" })).toHaveValue(manifestSha256);
  expect(screen.getByRole("checkbox")).toBeChecked();
  expect(screen.getByRole("combobox", { name: "Archive" })).toBeDisabled();
  expect(screen.getByRole("textbox", { name: "Manifest SHA-256" })).toBeDisabled();
  expect(screen.getByRole("checkbox")).toBeDisabled();
  expect(mocks.redirect).not.toHaveBeenCalled();
  expect(mocks.revalidate).not.toHaveBeenCalled();

  view.rerender(<ArchiveReviewForm {...scope} initialOperationId={refreshedOperationId}
    archives={[{ generationAuditId: refreshedOperationId, label: "crecy-portfolio-new.zip" }]} />);
  expect(screen.getByRole("combobox", { name: "Archive" })).toHaveDisplayValue(archives[0].label);
  fireEvent.click(screen.getByRole("button", { name: "Retry the same archive review" }));
  await waitFor(() => expect(mocks.record).toHaveBeenCalledTimes(2));
  for (const [form] of mocks.record.mock.calls) {
    expect(Object.fromEntries(form)).toEqual({
      ...scope, caseVersion: "2", intakeVersion: "3", generationAuditId, manifestSha256,
      confirmed: "on", operationId: initialOperationId,
    });
  }
});

it.each([
  ["saved", page],
  ["mfa", `/settings/security/mfa?returnTo=${encodeURIComponent(page)}`],
  ["changed", `${page}?archiveError=changed#archive-review`],
  ["checksum", `${page}?archiveError=checksum#archive-review`],
  ["forbidden", `${page}?archiveError=forbidden#archive-review`],
])("preserves the existing redirect when the outcome is %s", async (outcome, path) => {
  const form = new FormData();
  mocks.record.mockResolvedValue(outcome);
  await expect(saveWorkspaceArchiveReviewAction({ retry: true }, form)).rejects.toThrow("Next.js redirect");
  expect(mocks.record).toHaveBeenCalledExactlyOnceWith(form);
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(path);
  expect(mocks.revalidate).toHaveBeenCalledTimes(outcome === "saved" ? 1 : 0);
});

it("retains an eligible lookup when the owner needs to correct the checksum", async () => {
  const archiveFilename = `crecy-portfolio-${generationAuditId}.zip`;
  const form = new FormData();
  form.set("archiveFilename", archiveFilename);
  mocks.record.mockResolvedValue("checksum");
  await expect(saveWorkspaceArchiveReviewAction({ retry: false }, form)).rejects.toThrow("Next.js redirect");
  expect(mocks.redirect).toHaveBeenCalledExactlyOnceWith(`${page}?archiveFilename=${archiveFilename}&archiveError=checksum#archive-review`);
  expect(mocks.revalidate).not.toHaveBeenCalled();
});
