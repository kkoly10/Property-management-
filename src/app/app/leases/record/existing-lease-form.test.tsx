import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ExistingLeaseForm, householdFromSignedRenters } from "./existing-lease-form";
import { resolveLeaseSources } from "./lease-source-state";
import type { LeasePropertyOption } from "@/lib/validation/existing-lease-options";

const propertyId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const unitId = "30000000-0000-4000-8000-000000000003";
const documentId = "40000000-0000-4000-8000-000000000004";
const versionId = "50000000-0000-4000-8000-000000000005";
const oldVersionId = "60000000-0000-4000-8000-000000000006";
const actorId = "70000000-0000-4000-8000-000000000007";
const anotherUnitId = "80000000-0000-4000-8000-000000000008";
const anotherPropertyId = "90000000-0000-4000-8000-000000000009";
const receipt = {
  householdId: propertyId, leaseId: organizationId, tenancyId: actorId, receivableAccountId: unitId,
  chargeScheduleId: documentId, signedDocumentVersionId: versionId, possessionStatus: "active",
};
const draftKey = `crecy:existing-lease-draft:${organizationId}:${actorId}`;
const property: LeasePropertyOption = { id: propertyId, organizationId, name: "Fixture property", currencyCode: "USD" };
const anotherProperty = { ...property, id: anotherPropertyId, name: "Another property" };
const unit = { id: unitId, propertyId, unitCode: "101" };
const anotherUnit = { id: anotherUnitId, propertyId, unitCode: "102" };
const document = { id: documentId, versionId, versionNumber: 2, propertyId, unitId, title: "External lease", filename: "signed-v2.pdf" };
const anotherDocument = { ...document, id: oldVersionId, versionId: oldVersionId, unitId: anotherUnitId, title: "Unit 102 signed PDF" };
const savedDraft = {
  propertyId, unitId, householdName: "Restored household",
  members: [{ id: "primary", firstName: "Jordan", lastName: "Rivera", email: "", phoneE164: "", primaryContact: true, financiallyResponsible: true }],
  source: "operator_supplied", externalReference: "", startDate: "2026-12-01", endDate: "", rentAmount: "1500.00",
  rentFrequency: "monthly", openingBalance: "0.00", firstChargeDueDate: "",
};

function optionPage<T>(items: T[], selected: T | null = null, nextId: string | null = null) {
  return { items, selected, nextId, total: items.length, invalidCursor: false, scopeUnavailable: false };
}

function jsonPage<T>(items: T[], selected: T | null = null, nextId: string | null = null) {
  return new Response(JSON.stringify({ mode: "ready", ...optionPage(items, selected, nextId) }));
}

function renderForm(hasUnit = true) {
  return render(<ExistingLeaseForm
    organizationId={organizationId}
    actorId={actorId}
    requested={hasUnit ? { propertyId, unitId } : {}}
    initial={{
      pages: { properties: optionPage([property], null, propertyId), units: optionPage([unit, anotherUnit]), documents: hasUnit ? optionPage([document]) : null },
      sources: { propertyId, unitId: hasUnit ? unitId : "", signedDocumentVersionId: "" },
      issue: null,
    }}
  />);
}

function reviewLease() {
  fireEvent.change(screen.getByLabelText("Household display name"), { target: { value: "Rivera household " } });
  fireEvent.change(screen.getByLabelText("First name"), { target: { value: "Jordan" } });
  fireEvent.change(screen.getByLabelText("Last name"), { target: { value: "Rivera" } });
  fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-12-01" } });
  fireEvent.change(screen.getByLabelText("Rent amount (USD)"), { target: { value: "1500.00" } });
  fireEvent.change(screen.getByLabelText("Scanned signed lease version"), { target: { value: versionId } });
  fireEvent.click(screen.getByRole("button", { name: "Review tenancy" }));
}

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/app/leases/record");
});

it("shows and submits the exact PDF version reviewed by the operator", async () => {
  const fetchActivation = vi.fn().mockResolvedValue(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", fetchActivation);
  renderForm();

  reviewLease();

  expect(screen.getByRole("link", { name: "Download selected PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  expect(screen.getAllByText("External lease · v2 · signed-v2.pdf")).toHaveLength(2);
  expect(fetchActivation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and activate tenancy" }));
  await waitFor(() => expect(fetchActivation).toHaveBeenCalledOnce());
  const [url, options] = fetchActivation.mock.calls[0];
  expect(url).toBe("/api/v1/tenancies/activate-existing-lease");
  expect(JSON.parse(options.body)).toMatchObject({
    expectedActorId: actorId, organizationId, propertyId, unitId, household: { displayName: "Rivera household" },
    lease: { signedDocumentId: documentId, signedDocumentVersionId: versionId },
  });
  expect(await screen.findByText("Tenancy activated")).toBeVisible();
  // The confirmation names the home in words and leads with inviting the residents of this lease.
  expect(screen.getByText("Rivera household")).toBeVisible();
  expect(screen.getByText("Fixture property · Unit 101")).toBeVisible();
  expect(screen.queryByText(new RegExp(receipt.tenancyId))).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Invite residents" })).toHaveAttribute("href", `/app/residents?tenancy=${receipt.tenancyId}`);
  expect(screen.getByRole("link", { name: "Record move-in" })).toHaveAttribute("href", `/app/tenancies/${receipt.tenancyId}/move-in`);
  expect(screen.queryByRole("link", { name: "Tenancy closeout" })).not.toBeInTheDocument();
});

it.each([
  { reason: "lost response", response: () => Promise.reject(new TypeError("Failed to fetch")) },
  { reason: "missing receipt", response: () => Promise.resolve(Response.json({}, { status: 201 })) },
  { reason: "malformed JSON", response: () => Promise.resolve(new Response("invalid", { status: 201 })) },
  { reason: "different PDF", response: () => Promise.resolve(Response.json({ ...receipt, signedDocumentVersionId: oldVersionId }, { status: 201 })) },
  { reason: "unconfirmed server response", response: () => Promise.resolve(Response.json({ error: "Unconfirmed" }, { status: 502 })) },
])("confirms the unchanged activation after $reason", async ({ response }) => {
  const fetchActivation = vi.fn().mockImplementationOnce(response).mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", fetchActivation);
  renderForm();
  reviewLease();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and activate tenancy" }));

  const confirm = await screen.findByRole("button", { name: "Confirm activation" });
  await waitFor(() => expect(confirm).toHaveFocus());
  expect(screen.getByLabelText("Household display name")).toBeDisabled();
  expect(screen.getByLabelText("Scanned signed lease version")).toBeDisabled();
  expect(localStorage.getItem(draftKey)).not.toBeNull();
  expect(screen.queryByText("Tenancy activated")).not.toBeInTheDocument();
  fireEvent.click(confirm);
  expect(await screen.findByText("Tenancy activated")).toBeVisible();
  expect(fetchActivation.mock.calls[1]).toEqual(fetchActivation.mock.calls[0]);
  expect(localStorage.getItem(draftKey)).toBeNull();
});

it("keeps an unconfirmed original pending through a later workspace denial", async () => {
  const fetchActivation = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValueOnce(Response.json({ error: "Open the original workspace." }, { status: 409 }))
    .mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", fetchActivation);
  renderForm();
  reviewLease();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and activate tenancy" }));
  fireEvent.click(await screen.findByRole("button", { name: "Confirm activation" }));
  expect(await screen.findByText("Open the original workspace.")).toBeVisible();
  expect(screen.getByLabelText("Household display name")).toBeDisabled();

  fireEvent.click(screen.getByRole("button", { name: "Confirm activation" }));
  expect(await screen.findByText("Tenancy activated")).toBeVisible();
  expect(fetchActivation.mock.calls[2]).toEqual(fetchActivation.mock.calls[0]);
});

it("lets an operator revise the draft after a definitive initial rejection", async () => {
  const fetchActivation = vi.fn().mockResolvedValueOnce(Response.json({ error: "Choose the scanned PDF." }, { status: 422 }))
    .mockResolvedValueOnce(Response.json(receipt, { status: 201 }));
  vi.stubGlobal("fetch", fetchActivation);
  renderForm();
  reviewLease();
  fireEvent.click(screen.getByRole("button", { name: "Confirm and activate tenancy" }));
  expect(await screen.findByText("Choose the scanned PDF.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Confirm activation" })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Household display name"), { target: { value: "Corrected household" } });
  fireEvent.click(screen.getByRole("button", { name: "Review tenancy" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm and activate tenancy" }));
  expect(await screen.findByText("Tenancy activated")).toBeVisible();
  expect(fetchActivation.mock.calls[1][1].headers["idempotency-key"]).not.toBe(fetchActivation.mock.calls[0][1].headers["idempotency-key"]);
  expect(JSON.parse(fetchActivation.mock.calls[1][1].body).household.displayName).toBe("Corrected household");
});

it.each([
  { signedDocumentId: documentId },
  { signedDocumentVersionId: oldVersionId },
])("requires a new selection when the saved draft lacks a current version", async (savedSelection) => {
  localStorage.setItem(draftKey, JSON.stringify({ ...savedDraft, ...savedSelection }));
  const fetchOptions = vi.fn()
    .mockResolvedValueOnce(jsonPage([], property))
    .mockResolvedValueOnce(jsonPage([], unit))
    .mockResolvedValueOnce(jsonPage([document]));
  vi.stubGlobal("fetch", fetchOptions);
  renderForm();
  fireEvent.click(screen.getByRole("button", { name: "Resume saved draft" }));
  await waitFor(() => expect(screen.getByLabelText("Household display name")).toHaveValue("Restored household"));
  expect(screen.getByLabelText("Household display name")).toHaveValue("Restored household");
  expect(screen.getByLabelText("Scanned signed lease version")).toHaveValue("");
  expect(screen.queryByRole("link", { name: "Download selected PDF" })).toBeNull();
  expect(screen.getByRole("button", { name: "Review tenancy" })).toBeDisabled();
  expect(fetchOptions.mock.calls.map(([, init]) => JSON.parse(init.body))).toEqual([
    { organizationId, expectedActorId: actorId, kind: "properties", selectedId: propertyId },
    { organizationId, expectedActorId: actorId, kind: "units", propertyId, selectedId: unitId },
    { organizationId, expectedActorId: actorId, kind: "documents", propertyId, unitId, selectedId: savedSelection.signedDocumentVersionId },
  ]);
});

it("recovers the exact off-page source selections and treats a superseded PDF as unavailable", async () => {
  const read = vi.fn().mockResolvedValueOnce(optionPage([anotherUnit], unit)).mockResolvedValueOnce(optionPage([document]));
  const initial = await resolveLeaseSources(optionPage([anotherProperty], property), { propertyId, unitId, versionId: oldVersionId }, read);
  render(<ExistingLeaseForm organizationId={organizationId} actorId={actorId} requested={{ propertyId, unitId, versionId: oldVersionId }} initial={initial} />);

  expect(read.mock.calls).toEqual([[{ kind: "units", propertyId, selectedId: unitId }], [{ kind: "documents", propertyId, unitId, selectedId: oldVersionId }]]);
  expect(screen.getByLabelText("Property")).toHaveValue(propertyId);
  expect(screen.getByLabelText("Unit")).toHaveValue(unitId);
  expect(screen.getByLabelText("Scanned signed lease version")).toHaveValue("");
  expect(screen.getByText("The requested signed PDF version is unavailable. Choose the current scanned version.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Download selected PDF" })).toBeNull();
});

it("restores a valid exact PDF outside the draft's first page with its terms", async () => {
  localStorage.setItem(draftKey, JSON.stringify({ ...savedDraft, signedDocumentVersionId: versionId }));
  vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(jsonPage([anotherProperty], property))
    .mockResolvedValueOnce(jsonPage([anotherUnit], unit)).mockResolvedValueOnce(jsonPage([], document)));
  renderForm(false);
  fireEvent.click(screen.getByRole("button", { name: "Resume saved draft" }));

  expect(await screen.findByRole("link", { name: "Download selected PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  expect(screen.getByLabelText("Household display name")).toHaveValue("Restored household");
  expect(screen.getByLabelText("Rent amount (USD)")).toHaveValue("1500.00");
  expect(screen.getByLabelText("Scanned signed lease version")).toHaveValue(versionId);
  expect(window.location.search).toContain(`versionId=${versionId}`);
});

it("does not reassign an inaccessible deep link to the first visible property", async () => {
  const read = vi.fn();
  const initial = await resolveLeaseSources(optionPage([property]), { propertyId: anotherPropertyId, unitId }, read);
  render(<ExistingLeaseForm organizationId={organizationId} actorId={actorId} requested={{ propertyId: anotherPropertyId, unitId }} initial={initial} />);

  expect(read).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Property")).toHaveValue("");
  expect(screen.getByLabelText("Unit")).toBeDisabled();
  expect(screen.getByText("The requested property is unavailable. Choose a property to continue.")).toBeVisible();
});

it("keeps entered terms and the chosen property while paging and ignores a previous unit's late response", async () => {
  let finishFirstUnit!: (response: Response) => void;
  const fetchOptions = vi.fn()
    .mockResolvedValueOnce(jsonPage([anotherProperty], property))
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishFirstUnit = resolve; }))
    .mockResolvedValueOnce(jsonPage([anotherDocument]));
  vi.stubGlobal("fetch", fetchOptions);
  renderForm(false);
  fireEvent.change(screen.getByLabelText("Household display name"), { target: { value: "Work in progress" } });
  fireEvent.click(screen.getByRole("button", { name: "Load more property options" }));
  await screen.findByRole("option", { name: "Another property" });
  expect(JSON.parse(fetchOptions.mock.calls[0][1].body)).toEqual({ organizationId, kind: "properties", query: "", afterId: propertyId, selectedId: propertyId });
  expect(screen.getByLabelText("Property")).toHaveValue(propertyId);
  fireEvent.change(screen.getByLabelText("Unit"), { target: { value: unitId } });
  fireEvent.change(screen.getByLabelText("Unit"), { target: { value: anotherUnitId } });
  await screen.findByRole("option", { name: /Unit 102 signed PDF/ });
  await act(async () => finishFirstUnit(jsonPage([document])));

  expect(fetchOptions.mock.calls[1][1].signal.aborted).toBe(true);
  expect(screen.queryByRole("option", { name: /External lease/ })).toBeNull();
  expect(screen.getByLabelText("Household display name")).toHaveValue("Work in progress");
  fireEvent.change(screen.getByLabelText("Scanned signed lease version"), { target: { value: oldVersionId } });
  expect(new URLSearchParams(window.location.search)).toEqual(new URLSearchParams({ propertyId, unitId: anotherUnitId, versionId: oldVersionId }));
  expect(window.location.search).not.toContain("Work+in+progress");
});

it("ignores unbound and other workspace or account drafts", async () => {
  const legacy = JSON.stringify({ propertyId, unitId, householdName: "Prior draft", members: [] });
  localStorage.setItem("crecy:existing-lease-draft", legacy);
  localStorage.setItem(`crecy:existing-lease-draft:${anotherPropertyId}:${actorId}`, legacy);
  localStorage.setItem(`crecy:existing-lease-draft:${organizationId}:${anotherPropertyId}`, legacy);
  const fetchOptions = vi.fn();
  vi.stubGlobal("fetch", fetchOptions);
  renderForm();
  fireEvent.click(screen.getByRole("button", { name: "Resume saved draft" }));

  expect(await screen.findByText("No saved lease draft is available in this browser.")).toBeVisible();
  expect(screen.getByLabelText("Household display name")).toHaveValue("");
  expect(localStorage.getItem("crecy:existing-lease-draft")).toBe(legacy);
  expect(fetchOptions).not.toHaveBeenCalled();
});

it.each([false, true])("does not hydrate household fields after a draft session changes (mid-read: %s)", async (midRead) => {
  localStorage.setItem(draftKey, JSON.stringify({ ...savedDraft, signedDocumentVersionId: versionId }));
  const fetchOptions = vi.fn();
  if (midRead) fetchOptions.mockResolvedValueOnce(jsonPage([], property)).mockResolvedValueOnce(jsonPage([], unit));
  fetchOptions.mockResolvedValueOnce(new Response(null, { status: 409 }));
  vi.stubGlobal("fetch", fetchOptions);
  renderForm(false);
  fireEvent.click(screen.getByRole("button", { name: "Resume saved draft" }));

  expect(await screen.findByText("The saved draft's home is unavailable. Choose a property and unit to start a new draft.")).toBeVisible();
  expect(screen.getByLabelText("Household display name")).toHaveValue("");
  expect(screen.queryByRole("link", { name: "Download selected PDF" })).toBeNull();
  expect(fetchOptions).toHaveBeenCalledTimes(midRead ? 3 : 1);
  expect(JSON.parse(fetchOptions.mock.calls[0][1].body)).toEqual({ organizationId, expectedActorId: actorId, kind: "properties", selectedId: propertyId });
});

it("starts the household from the renters who signed the agreement", () => {
  const shared = householdFromSignedRenters([
    { name: "Ana María Rivera", email: "ana@example.com" },
    { name: "Luis Rivera", email: "luis@example.com" },
  ]);
  expect(shared.householdName).toBe("Rivera household");
  expect(shared.members.map(({ firstName, lastName, email, primaryContact, financiallyResponsible }) =>
    [firstName, lastName, email, primaryContact, financiallyResponsible])).toEqual([
    ["Ana María", "Rivera", "ana@example.com", true, true],
    ["Luis", "Rivera", "luis@example.com", false, true],
  ]);
  const mixed = householdFromSignedRenters([{ name: "Prince", email: "p@example.com" }, { name: "Jo Lee", email: "jo@example.com" }]);
  expect(mixed.householdName).toBe("Prince & Jo Lee");
  expect(mixed.members[0]).toMatchObject({ firstName: "Prince", lastName: "" });
});
