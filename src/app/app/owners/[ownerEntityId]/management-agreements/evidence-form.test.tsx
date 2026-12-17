import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ManagementAgreementOption, ManagementAgreementOptionsPage } from "@/lib/validation/management-agreement-options";
import { ManagementAgreementEvidenceForm } from "./evidence-form";
import { evidencePickerState } from "./evidence-picker-state";

vi.mock("./actions", () => ({ saveManagementAgreementEvidence: vi.fn() }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const propertyId = "10000000-0000-4000-8000-000000000002";
const ownerId = "10000000-0000-4000-8000-000000000003";
const bookId = "10000000-0000-4000-8000-000000000004";
const recordId = "10000000-0000-4000-8000-000000000005";
const operationId = "10000000-0000-4000-8000-000000000006";
const reviewId = "10000000-0000-4000-8000-000000000007";
const interestId = "10000000-0000-4000-8000-000000000008";
const first = { id: "20000000-0000-4000-8000-000000000001", documentId: "30000000-0000-4000-8000-000000000001",
  title: "Agreement", filename: "signed.pdf", sha256: "a".repeat(64) };
const second = { ...first, id: "20000000-0000-4000-8000-000000000002", documentId: "30000000-0000-4000-8000-000000000002", sha256: "b".repeat(64) };
const scope = { organizationId, propertyId, ownerId, bookId, recordId, operationId, revision: 0 };
const interests = [{ id: interestId, startsOn: "2026-01-01", endsOn: null }];
const path = `/app/owners/${ownerId}/management-agreements`;

function optionPage(items: ManagementAgreementOption[], selected: ManagementAgreementOption | null = null, nextId: string | null = null): ManagementAgreementOptionsPage {
  return { items, total: items.length, nextId, selected, invalidCursor: false, scopeUnavailable: false };
}

function apiPage(page: ManagementAgreementOptionsPage) {
  return new Response(JSON.stringify({ mode: "ready", ...page }));
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", path);
});

it("pages exact tied choices without clearing dates and binds the evidence value to the selected PDF digest", async () => {
  const browse = vi.fn().mockResolvedValue(apiPage(optionPage([second], first)));
  vi.stubGlobal("fetch", browse);
  const { container } = render(<ManagementAgreementEvidenceForm scope={scope} action="recorded" interests={interests}
    initialPage={optionPage([first], null, first.id)} />);
  fireEvent.change(screen.getByLabelText("Signed on"), { target: { value: "2026-11-01" } });
  fireEvent.change(screen.getByLabelText("Signed agreement PDF"), { target: { value: first.id } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I reviewed this exact PDF/ }));
  fireEvent.click(screen.getByRole("button", { name: "Load more signed agreement pdf options" }));
  expect(await screen.findByRole("option", { name: /bbbbbbbbbbbb/ })).toBeVisible();
  expect(screen.getByLabelText("Signed agreement PDF")).toHaveValue(first.id);
  expect(screen.getByRole("checkbox", { name: /I reviewed this exact PDF/ })).toBeChecked();
  const [url, init] = browse.mock.calls[0];
  expect(url).toBe(`/api/v1/owners/${ownerId}/management-agreements/evidence-options`);
  expect(JSON.parse(init.body)).toEqual({ organizationId, propertyId, bookId, query: "", afterId: first.id, selectedId: first.id });

  fireEvent.change(screen.getByLabelText("Signed agreement PDF"), { target: { value: second.id } });
  expect(screen.getByLabelText("Signed on")).toHaveValue("2026-11-01");
  expect(screen.getByRole("checkbox", { name: /I reviewed this exact PDF/ })).not.toBeChecked();
  expect(screen.getByRole("link", { name: "Review this exact PDF" })).toHaveAttribute("href", `/api/v1/documents/${second.documentId}/download?versionId=${second.id}`);
  const review = new FormData(container.querySelector("form")!);
  expect(review.get("file")).toBe(`${second.id}:${second.sha256}`);
  expect(review.get("interestId")).toBe(interestId);
});

it("recovers the exact scoped replacement independently of Record and preserves existing history cursor URLs", () => {
  const q = "a".repeat(100);
  const before = "10000000-0000-4000-8000-000000000009";
  window.history.replaceState(null, "", `${path}?property=${propertyId}&before=${before}&q=${q}&replaceReview=${reviewId}&replaceVersionId=${second.id}`);
  const search = Object.fromEntries(new URLSearchParams(window.location.search));
  render(<>
    <ManagementAgreementEvidenceForm scope={scope} action="recorded" interests={interests} initialPage={optionPage([first])} pickerState={evidencePickerState(search, "recorded")} />
    <ManagementAgreementEvidenceForm scope={{ ...scope, revision: 1 }} action="replaced" reviewId={reviewId} interests={interests}
      initialPage={optionPage([first], second)} pickerState={evidencePickerState(search, "replaced")} />
  </>);
  const record = within(screen.getByRole("button", { name: "Record reviewed agreement" }).closest("form")!);
  const replace = within(screen.getByRole("button", { name: "Record replacement evidence" }).closest("form")!);
  expect(record.getByLabelText("Signed agreement PDF")).toHaveValue("");
  expect(record.getByRole("searchbox")).toHaveValue(q);
  expect(replace.getByLabelText("Signed agreement PDF")).toHaveValue(second.id);
  fireEvent.change(replace.getByLabelText("Reason"), { target: { value: "Corrected external copy" } });
  fireEvent.change(record.getByLabelText("Signed agreement PDF"), { target: { value: first.id } });
  const params = new URLSearchParams(window.location.search);
  expect(params.get("before")).toBe(before);
  expect(params.get("q")).toBe(q);
  expect(params.get("versionId")).toBe(first.id);
  expect(params.get("replaceReview")).toBe(reviewId);
  expect(params.get("replaceVersionId")).toBe(second.id);
  expect(replace.getByLabelText("Reason")).toHaveValue("Corrected external copy");
});

it("withholds a superseded source without substituting a clean file, then allows filename search", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(apiPage(optionPage([first]))));
  render(<ManagementAgreementEvidenceForm scope={scope} action="recorded" interests={interests}
    initialPage={optionPage([first])} pickerState={evidencePickerState({ versionId: second.id }, "recorded")} />);
  expect(screen.getByText("The selected PDF version is unavailable. Choose the current scanned version.")).toBeVisible();
  expect(screen.getByLabelText("Signed agreement PDF")).toHaveValue("");
  expect(screen.getByRole("button", { name: "Record reviewed agreement" })).toBeDisabled();
  expect(screen.queryByRole("link", { name: "Review this exact PDF" })).toBeNull();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "signed.pdf" } });
  fireEvent.click(screen.getByRole("button", { name: "Search signed agreement pdf options" }));
  await screen.findByText("1 matching options.");
  fireEvent.change(screen.getByLabelText("Signed agreement PDF"), { target: { value: first.id } });
  expect(screen.getByRole("button", { name: "Record reviewed agreement" })).toBeEnabled();
});
