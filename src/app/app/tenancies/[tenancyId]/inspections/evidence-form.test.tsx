import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { InspectionEvidenceOption, InspectionEvidenceOptionsPage } from "@/lib/validation/inspection-evidence-options";
import { InspectionEvidenceForm } from "./evidence-form";

const { attach, refresh } = vi.hoisted(() => ({ attach: vi.fn(), refresh: vi.fn() }));
vi.mock("./delivery-action", () => ({ attachInspectionEvidence: attach }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const inspectionId = "30000000-0000-4000-8000-000000000003";
const firstFile = { versionId: "40000000-0000-4000-8000-000000000004", title: "Hall photo", version: 2, filename: "hall-before.png" };
const nextFile = { ...firstFile, versionId: "50000000-0000-4000-8000-000000000005", filename: "hall-after.png" };
const olderFile = { ...firstFile, versionId: "60000000-0000-4000-8000-000000000006", version: 1, filename: "hall-original.png" };
const path = `/app/tenancies/${tenancyId}/inspections`;
const actorId = "70000000-0000-4000-8000-000000000007";
const receipt = { organizationId, tenancyId, inspectionId, versionId: nextFile.versionId, expectedActorId: actorId };
const recovery = `${path}?inspection=${inspectionId}&evidenceVersion=${nextFile.versionId}#linked-inspection-evidence-${nextFile.versionId}`;

function optionPage(items: InspectionEvidenceOption[], selected: InspectionEvidenceOption | null = null, nextId: string | null = null): InspectionEvidenceOptionsPage {
  return { canAttach: true, items, total: items.length, nextId, selected, invalidCursor: false, scopeUnavailable: false };
}

function jsonPage(page: InspectionEvidenceOptionsPage) {
  return new Response(JSON.stringify({ mode: "ready", ...page }));
}

function form(initialPage: InspectionEvidenceOptionsPage | null, options?: { initialQuery?: string; requestedVersion?: string; linkedCount?: number; actorId?: string }) {
  return <InspectionEvidenceForm actorId={options?.actorId ?? actorId} organizationId={organizationId} tenancyId={tenancyId} inspectionId={inspectionId}
    initialPage={initialPage} initialQuery={options?.initialQuery ?? ""} requestedVersion={options?.requestedVersion}
    linkedCount={options?.linkedCount ?? 0} />;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  attach.mockReset();
  refresh.mockReset();
  window.history.replaceState(null, "", path);
});

it("restores an exact eligible off-page version and submits it through the existing attachment action", async () => {
  const query = "hall-after.png";
  window.history.replaceState(null, "", `${path}?inspection=${inspectionId}&evidence=${query}&evidenceVersion=${nextFile.versionId}`);
  attach.mockResolvedValue({ status: "success", receipt });
  const { container, rerender } = render(form(optionPage([firstFile], nextFile), { initialQuery: query, requestedVersion: nextFile.versionId }));
  expect(screen.getByRole("searchbox", { name: "Search scanned version" })).toHaveValue(query);
  expect(screen.getByLabelText("Scanned version")).toHaveValue(nextFile.versionId);
  expect(screen.getByRole("option", { name: "Hall photo · version 2 · hall-after.png" })).toBeVisible();
  expect(screen.queryByRole("link")).toBeNull();

  fireEvent.submit(container.querySelector("form")!);
  expect(await screen.findByText("Evidence attached.")).toBeVisible();
  expect(Object.fromEntries(attach.mock.calls[0][0])).toEqual(receipt);
  expect(screen.getByRole("link", { name: "View linked evidence" })).toHaveAttribute("href", recovery);
  expect(refresh).toHaveBeenCalledOnce();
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

it("keeps the captured evidence and same request when an unconfirmed attachment is followed by a refusal", async () => {
  window.history.replaceState(null, "", `${path}?inspection=${inspectionId}&evidence=hall-after.png&evidenceVersion=${nextFile.versionId}`);
  attach.mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce({ status: "error", message: "Sign in as the original operator to finish attaching this evidence." })
    .mockResolvedValueOnce({ status: "success", receipt });
  render(form(optionPage([firstFile], nextFile), { initialQuery: "hall-after.png", requestedVersion: nextFile.versionId }));

  fireEvent.click(screen.getByRole("button", { name: "Attach evidence" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The evidence attachment could not be confirmed.");
  const retry = screen.getByRole("button", { name: "Retry same attachment" });
  await waitFor(() => expect(retry).toHaveFocus());
  const select = screen.getByLabelText("Scanned version");
  expect(select).toHaveValue(nextFile.versionId);
  expect(select).toBeDisabled();
  expect(screen.getByRole("searchbox", { name: "Search scanned version" })).toBeDisabled();
  const readback = screen.getByRole("link", { name: /Check linked evidence/ });
  expect(readback).toHaveAttribute("href", recovery);
  expect(readback).toHaveAttribute("target", "_blank");

  fireEvent.click(retry);
  expect(await screen.findByText(/The latest retry was rejected/)).toBeVisible();
  expect(retry).toBeEnabled();
  expect(select).toHaveValue(nextFile.versionId);
  expect(refresh).not.toHaveBeenCalled();
  expect(new URLSearchParams(window.location.search).get("evidenceVersion")).toBe(nextFile.versionId);

  fireEvent.click(retry);
  expect(await screen.findByText("Evidence attached.")).toBeVisible();
  expect(attach.mock.calls[1][0]).toBe(attach.mock.calls[0][0]);
  expect(attach.mock.calls[2][0]).toBe(attach.mock.calls[0][0]);
  expect(refresh).toHaveBeenCalledOnce();
  expect(new URLSearchParams(window.location.search).get("evidence")).toBe("hall-after.png");
  expect(new URLSearchParams(window.location.search).get("evidenceVersion")).toBeNull();
});

it.each(["inspectionId", "versionId", "expectedActorId"] as const)("keeps an attachment with a mismatched %s receipt unconfirmed", async (key) => {
  attach.mockResolvedValue({ status: "success", receipt: { ...receipt, [key]: olderFile.versionId } });
  render(form(optionPage([nextFile]), { requestedVersion: nextFile.versionId }));
  fireEvent.click(screen.getByRole("button", { name: "Attach evidence" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The evidence attachment could not be confirmed.");
  expect(screen.queryByText("Evidence attached.")).not.toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();
});

it("allows an ordinary corrected choice after a clear first refusal", async () => {
  attach.mockResolvedValue({ status: "error", message: "The evidence could not be attached. Check the file and inspection scope." });
  render(form(optionPage([nextFile, firstFile]), { requestedVersion: nextFile.versionId }));
  fireEvent.click(screen.getByRole("button", { name: "Attach evidence" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The evidence could not be attached.");
  expect(screen.queryByRole("button", { name: "Retry same attachment" })).not.toBeInTheDocument();
  const select = screen.getByLabelText("Scanned version");
  expect(select).toBeEnabled();
  fireEvent.change(select, { target: { value: firstFile.versionId } });
  expect(select).toHaveValue(firstFile.versionId);
});
