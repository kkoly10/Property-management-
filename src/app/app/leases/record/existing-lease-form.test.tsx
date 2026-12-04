import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ExistingLeaseForm } from "./existing-lease-form";

const propertyId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const unitId = "30000000-0000-4000-8000-000000000003";
const documentId = "40000000-0000-4000-8000-000000000004";
const versionId = "50000000-0000-4000-8000-000000000005";
const oldVersionId = "60000000-0000-4000-8000-000000000006";

function renderForm() {
  return render(<ExistingLeaseForm
    initialPropertyId={propertyId}
    initialUnitId={unitId}
    properties={[{ id: propertyId, organizationId, name: "Fixture property", currencyCode: "USD" }]}
    units={[{ id: unitId, propertyId, unitCode: "101" }]}
    documents={[{ id: documentId, versionId, versionNumber: 2, propertyId, unitId, title: "External lease", filename: "signed-v2.pdf" }]}
    disabled={false}
  />);
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("shows and submits the exact PDF version reviewed by the operator", async () => {
  const fetchActivation = vi.fn().mockResolvedValue(new Response(JSON.stringify({
    tenancyId: "70000000-0000-4000-8000-000000000007", signedDocumentVersionId: versionId,
  }), { status: 201 }));
  vi.stubGlobal("fetch", fetchActivation);
  renderForm();

  fireEvent.change(screen.getByLabelText("Household display name"), { target: { value: "Rivera household" } });
  fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Jordan" } });
  fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Rivera" } });
  fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-12-01" } });
  fireEvent.change(screen.getByLabelText("Rent amount (USD)"), { target: { value: "1500.00" } });
  fireEvent.change(screen.getByLabelText("Scanned signed lease version"), { target: { value: versionId } });

  expect(screen.getByRole("link", { name: "Download selected PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  fireEvent.click(screen.getByRole("button", { name: "Review tenancy" }));
  expect(screen.getAllByText("External lease · v2 · signed-v2.pdf")).toHaveLength(2);
  expect(fetchActivation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and activate tenancy" }));
  await waitFor(() => expect(fetchActivation).toHaveBeenCalledOnce());
  const [url, options] = fetchActivation.mock.calls[0];
  expect(url).toBe("/api/v1/tenancies/activate-existing-lease");
  expect(JSON.parse(options.body).lease).toMatchObject({
    signedDocumentId: documentId, signedDocumentVersionId: versionId,
  });
  expect(await screen.findByText("Tenancy activated")).toBeVisible();
});

it.each([
  { signedDocumentId: documentId },
  { signedDocumentVersionId: oldVersionId },
])("requires a new selection when the saved draft lacks a current version", (savedSelection) => {
  localStorage.setItem("crecy:existing-lease-draft", JSON.stringify({
    propertyId, unitId, householdName: "Restored household", members: [], ...savedSelection,
  }));
  renderForm();
  fireEvent.click(screen.getByRole("button", { name: "Resume saved draft" }));
  expect(screen.getByLabelText("Household display name")).toHaveValue("Restored household");
  expect(screen.getByLabelText("Scanned signed lease version")).toHaveValue("");
  expect(screen.queryByRole("link", { name: "Download selected PDF" })).toBeNull();
});
