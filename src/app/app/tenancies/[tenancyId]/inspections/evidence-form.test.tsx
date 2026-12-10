import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InspectionEvidenceOption, InspectionEvidenceOptionsPage } from "@/lib/validation/inspection-evidence-options";
import { InspectionEvidenceForm } from "./evidence-form";

const attach = vi.hoisted(() => vi.fn());
vi.mock("./delivery-action", () => ({ attachInspectionEvidence: attach }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const inspectionId = "30000000-0000-4000-8000-000000000003";
const firstFile = { versionId: "40000000-0000-4000-8000-000000000004", title: "Hall photo", version: 2, filename: "hall-before.png" };
const nextFile = { ...firstFile, versionId: "50000000-0000-4000-8000-000000000005", filename: "hall-after.png" };
const olderFile = { ...firstFile, versionId: "60000000-0000-4000-8000-000000000006", version: 1, filename: "hall-original.png" };
const path = `/app/tenancies/${tenancyId}/inspections`;

function optionPage(items: InspectionEvidenceOption[], selected: InspectionEvidenceOption | null = null, nextId: string | null = null): InspectionEvidenceOptionsPage {
  return { canAttach: true, items, total: items.length, nextId, selected, invalidCursor: false, scopeUnavailable: false };
}

function jsonPage(page: InspectionEvidenceOptionsPage) {
  return new Response(JSON.stringify({ mode: "ready", ...page }));
}

function form(initialPage: InspectionEvidenceOptionsPage | null, options?: { initialQuery?: string; requestedVersion?: string; linkedCount?: number }) {
  return <InspectionEvidenceForm organizationId={organizationId} tenancyId={tenancyId} inspectionId={inspectionId}
    initialPage={initialPage} initialQuery={options?.initialQuery ?? ""} requestedVersion={options?.requestedVersion}
    linkedCount={options?.linkedCount ?? 0} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  attach.mockReset();
  window.history.replaceState(null, "", path);
});

it("restores an exact eligible off-page version and submits it through the existing attachment action", async () => {
  const query = "hall-after.png";
  window.history.replaceState(null, "", `${path}?inspection=${inspectionId}&evidence=${query}&evidenceVersion=${nextFile.versionId}`);
  attach.mockResolvedValue({ status: "success", message: "Evidence attached." });
  const { container, rerender } = render(form(optionPage([firstFile], nextFile), { initialQuery: query, requestedVersion: nextFile.versionId }));
  expect(screen.getByRole("searchbox", { name: "Search scanned version" })).toHaveValue(query);
  expect(screen.getByLabelText("Scanned version")).toHaveValue(nextFile.versionId);
  expect(screen.getByRole("option", { name: "Hall photo · version 2 · hall-after.png" })).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();

  fireEvent.submit(container.querySelector("form")!);
  expect(await screen.findByText("Evidence attached.")).toBeVisible();
  expect(Object.fromEntries(attach.mock.calls[0][1])).toEqual({ organizationId, tenancyId, inspectionId, versionId: nextFile.versionId });
  rerender(form(optionPage([firstFile]), { initialQuery: query, linkedCount: 1 }));
  expect(screen.getByLabelText("Scanned version")).toHaveValue("");
  expect(screen.queryByRole("option", { name: /hall-after\.png/ })).toBeNull();
  expect(screen.getByRole("button", { name: "Attach evidence" })).toBeDisabled();
  expect(screen.getByText("Evidence attached.")).toBeVisible();
  expect(new URLSearchParams(window.location.search).get("evidenceVersion")).toBeNull();
});

it("pages tied rows and searches filenames without losing the exact valid selection", async () => {
  const fetchOptions = vi.fn()
    .mockResolvedValueOnce(jsonPage(optionPage([nextFile], firstFile)))
    .mockResolvedValueOnce(jsonPage(optionPage([olderFile], firstFile)));
  vi.stubGlobal("fetch", fetchOptions);
  render(form(optionPage([firstFile], null, firstFile.versionId)));
  fireEvent.change(screen.getByLabelText("Scanned version"), { target: { value: firstFile.versionId } });
  fireEvent.click(screen.getByRole("button", { name: "Load more scanned version options" }));
  await screen.findByRole("option", { name: /hall-after\.png/ });
  expect(JSON.parse(fetchOptions.mock.calls[0][1].body)).toEqual({ organizationId, query: "", afterId: firstFile.versionId, selectedId: firstFile.versionId });

  fireEvent.change(screen.getByRole("searchbox", { name: "Search scanned version" }), { target: { value: "hall-original.png" } });
  fireEvent.click(screen.getByRole("button", { name: "Search scanned version options" }));
  await screen.findByRole("option", { name: /hall-original\.png/ });
  expect(screen.getByLabelText("Scanned version")).toHaveValue(firstFile.versionId);
  expect(screen.queryByRole("option", { name: /hall-after\.png/ })).toBeNull();
  expect(fetchOptions.mock.calls[1][0]).toBe(`/api/v1/tenancies/${tenancyId}/inspections/${inspectionId}/evidence-options`);
  expect(JSON.parse(fetchOptions.mock.calls[1][1].body)).toEqual({ organizationId, query: "hall-original.png", selectedId: firstFile.versionId });
  expect(new URLSearchParams(window.location.search).get("evidenceVersion")).toBe(firstFile.versionId);
  expect(attach).not.toHaveBeenCalled();
});

it("does not substitute another file when an exact linked version is unavailable", () => {
  render(form(optionPage([firstFile]), { requestedVersion: olderFile.versionId }));
  expect(screen.getByText("The selected evidence version is unavailable. Choose a scanned version.")).toBeVisible();
  expect(screen.getByLabelText("Scanned version")).toHaveValue("");
  expect(screen.getByRole("button", { name: "Attach evidence" })).toBeDisabled();
});

it("clears a prior choice from the attachment form when a live read locks or revokes the draft", async () => {
  const fetchOptions = vi.fn().mockResolvedValue(jsonPage({ ...optionPage([]), canAttach: false, scopeUnavailable: true }));
  vi.stubGlobal("fetch", fetchOptions);
  render(form(optionPage([nextFile], firstFile), { requestedVersion: firstFile.versionId }));
  fireEvent.click(screen.getByRole("button", { name: "Search scanned version options" }));
  expect(await screen.findByText("Evidence cannot be attached to this inspection. Reopen the report to check its status.")).toBeVisible();
  expect(screen.getByLabelText("Scanned version")).toHaveValue("");
  expect(screen.getByLabelText("Scanned version")).toBeDisabled();
  expect(screen.getByRole("button", { name: "Attach evidence" })).toBeDisabled();
  expect(screen.queryByRole("option", { name: /hall-before\.png/ })).toBeNull();
});

it("keeps the existing empty message for evidence awaiting scanning", () => {
  render(form(optionPage([])));
  expect(screen.getByText("No matching scanned versions.", { exact: true })).toBeVisible();
  expect(screen.getByRole("button", { name: "Attach evidence" })).toBeDisabled();
});
