import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { issueAgreementAction } from "@/lib/agreements/actions";
import type { StandaloneAgreementOptionsPage } from "@/lib/validation/standalone-agreement-options";
import { StandaloneAgreementIssueForm } from "./standalone-agreement-issue-form";
import { resolveStandaloneAgreementSources, standaloneAgreementSourceRequest } from "./standalone-agreement-sources";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation, usePathname: () => "/app/agreements/test-agreement" }));
vi.mock("@/lib/agreements/actions", () => ({
  issueAgreementAction: vi.fn(), issueApplicationAgreementAction: vi.fn(),
  closeAgreementAction: vi.fn(), resendAgreementInvitationAction: vi.fn(), signAgreementAction: vi.fn(),
}));
vi.mock("@/lib/agreements/filing-actions", () => ({ fileAgreementAction: vi.fn() }));

const property = { id: "20000000-0000-4000-8000-000000000002", name: "Fixture property" };
const otherProperty = { id: "d0000000-0000-4000-8000-00000000000d", name: "Second property" };
const firstUnit = { id: "10000000-0000-4000-8000-000000000001", code: "101", propertyId: property.id, property: property.name };
const otherUnit = { ...firstUnit, id: "80000000-0000-4000-8000-000000000008", code: "102" };
const organizationId = "30000000-0000-4000-8000-000000000003";
const actorId = "30000000-0000-4000-8000-000000000023";
const agreementId = "60000000-0000-4000-8000-000000000006";
const unitPdf = {
  id: "70000000-0000-4000-8000-000000000007", documentId: "90000000-0000-4000-8000-000000000009",
  propertyId: property.id, unitId: firstUnit.id, title: "Unit PDF", filename: "lease.pdf", version: 2,
};
const propertyPdf: StandaloneAgreementOptionsPage<"documents">["items"][number] = {
  id: "b0000000-0000-4000-8000-00000000000b", documentId: "a0000000-0000-4000-8000-00000000000a",
  propertyId: property.id, unitId: null, title: "Property PDF", filename: "lease-property.pdf", version: 1,
};

function optionPage<T>(items: T[], selected: T | null = null, nextId: string | null = null) {
  return { items, total: items.length, selected, nextId, invalidCursor: false, scopeUnavailable: false };
}

function jsonPage<T>(items: T[], selected: T | null = null, nextId: string | null = null) {
  return new Response(JSON.stringify({ mode: "ready", ...optionPage(items, selected, nextId) }));
}

function renderForm(initial?: Awaited<ReturnType<typeof resolveStandaloneAgreementSources>>) {
  return render(<StandaloneAgreementIssueForm organizationId={organizationId} actorId={actorId} agreementId={agreementId} initial={initial ?? {
    pages: { properties: optionPage([property], null, property.id), units: optionPage([firstUnit, otherUnit]), documents: null },
    sources: { propertyId: property.id, unitId: "", versionId: "" }, issue: null,
  }} />);
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/app/agreements");
});

it("retries the same standalone request after an unmatched receipt without accepting changed fields", async () => {
  const action = vi.mocked(issueAgreementAction);
  action.mockResolvedValueOnce({ status: "success", agreementId: propertyPdf.id })
    .mockResolvedValueOnce({ status: "success", agreementId });
  const { container } = renderForm({
    pages: { properties: optionPage([property]), units: optionPage([firstUnit]), documents: optionPage([unitPdf, propertyPdf]) },
    sources: { propertyId: property.id, unitId: firstUnit.id, versionId: unitPdf.id }, issue: null,
  });
  const emails = screen.getByLabelText("Renter email addresses");
  fireEvent.change(emails, { target: { value: "first@example.test\nsecond@example.test" } });
  fireEvent.change(screen.getByLabelText("Days to sign"), { target: { value: "8" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I have authority to sign/ }));
  fireEvent.submit(container.querySelector("form")!);

  expect(await screen.findByRole("alert")).toHaveTextContent("The signing request could not be confirmed.");
  expect(navigation.push).not.toHaveBeenCalled();
  expect(emails).toBeDisabled();
  expect(emails).toHaveValue("first@example.test\nsecond@example.test");
  const authority = screen.getByRole("checkbox", { name: /I have authority to sign/ });
  expect(authority).toBeDisabled();
  expect(authority).toBeChecked();
  expect(screen.getByLabelText("Agreement PDF version")).toBeDisabled();
  expect(screen.getByRole("link", { name: "Check signing request" })).toHaveAttribute("href", `/app/agreements/${agreementId}`);
  fireEvent.click(screen.getByRole("button", { name: "Retry same signing request" }));
  expect(await screen.findByText("Signing request confirmed.")).toBeVisible();
  expect(navigation.push).toHaveBeenCalledExactlyOnceWith(`/app/agreements/${agreementId}`);
  expect(action).toHaveBeenCalledTimes(2);
  expect(action.mock.calls[1][0]).toBe(action.mock.calls[0][0]);
  for (const [request] of action.mock.calls) {
    expect(Object.fromEntries(request)).toEqual({ organizationId, expectedActorId: actorId, agreementId, unitId: firstUnit.id,
      versionId: unitPdf.id, emails: "first@example.test\nsecond@example.test", validDays: "8", authority: "on" });
  }
});

it("submits the exact selected PDF and clears its authority confirmation when selecting different evidence", async () => {
  const fetchOptions = vi.fn()
    .mockResolvedValueOnce(jsonPage([unitPdf, propertyPdf]))
    .mockResolvedValueOnce(jsonPage([propertyPdf]));
  vi.stubGlobal("fetch", fetchOptions);
  const { container } = renderForm();
  const rental = screen.getByLabelText("Rental");
  const issue = screen.getByRole("button", { name: "Create signing request" });
  expect(screen.getByLabelText("Agreement PDF version")).toBeDisabled();
  expect(issue).toBeDisabled();

  fireEvent.change(rental, { target: { value: firstUnit.id } });
  await screen.findByRole("option", { name: /Unit PDF/ });
  const versions = screen.getByLabelText("Agreement PDF version");
  fireEvent.change(versions, { target: { value: unitPdf.id } });
  expect(screen.getByRole("link", { name: "Download selected PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${unitPdf.documentId}/download?versionId=${unitPdf.id}`);
  fireEvent.change(screen.getByLabelText("Renter email addresses"), { target: { value: "verified@example.test" } });
  fireEvent.change(screen.getByLabelText("Days to sign"), { target: { value: "8" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /I have authority to sign for this rental/ }));
  const values = new FormData(container.querySelector("form")!);
  expect(Object.fromEntries(values)).toMatchObject({ organizationId, agreementId, unitId: firstUnit.id, versionId: unitPdf.id,
    emails: "verified@example.test", validDays: "8", authority: "on" });

  fireEvent.change(versions, { target: { value: propertyPdf.id } });
  expect(screen.getByRole("checkbox", { name: /I have authority to sign for this rental/ })).not.toBeChecked();
  expect(screen.getByRole("link", { name: "Download selected PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${propertyPdf.documentId}/download?versionId=${propertyPdf.id}`);
  expect(new FormData(container.querySelector("form")!).get("versionId")).toBe(propertyPdf.id);

  fireEvent.change(rental, { target: { value: otherUnit.id } });
  await screen.findByRole("option", { name: /Property PDF/ });
  expect(screen.getByLabelText("Agreement PDF version")).toHaveValue("");
  expect(screen.queryByRole("option", { name: /Unit PDF/ })).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "Download selected PDF" })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Renter email addresses")).toHaveValue("verified@example.test");
  expect(screen.getByLabelText("Days to sign")).toHaveValue(8);
  expect(window.location.search).toBe(`?propertyId=${property.id}&unitId=${otherUnit.id}`);
});

it("requires renewed authority after replacing, adding or removing a renter but keeps equivalent formatting", () => {
  const { container } = renderForm({
    pages: { properties: optionPage([property]), units: optionPage([firstUnit]), documents: optionPage([unitPdf]) },
    sources: { propertyId: property.id, unitId: firstUnit.id, versionId: unitPdf.id }, issue: null,
  });
  const emails = screen.getByLabelText("Renter email addresses");
  const authority = () => screen.getByRole("checkbox", { name: /I have authority to sign/ });
  const changeRoster = (value: string) => fireEvent.change(emails, { target: { value } });
  const readForm = () => new FormData(container.querySelector("form")!);

  changeRoster("first@example.test\nsecond@example.test");
  fireEvent.click(authority());
  changeRoster("  FIRST@EXAMPLE.TEST, \n  second@EXAMPLE.test  ");
  expect(authority()).toBeChecked();
  expect(readForm().get("authority")).toBe("on");

  changeRoster("first@example.test\nreplacement@example.test");
  expect(authority()).not.toBeChecked();
  expect(readForm().has("authority")).toBe(false);
  fireEvent.click(authority());

  changeRoster("first@example.test\nreplacement@example.test\nthird@example.test");
  expect(authority()).not.toBeChecked();
  fireEvent.click(authority());

  changeRoster("first@example.test\nthird@example.test");
  expect(authority()).not.toBeChecked();
  expect(readForm().get("emails")).toBe("first@example.test\nthird@example.test");
  expect(readForm().get("versionId")).toBe(unitPdf.id);
});

it("keeps the exact off-page selection from a direct link and clears stale linked PDFs", async () => {
  const read = vi.fn().mockResolvedValueOnce(optionPage([otherUnit], firstUnit)).mockResolvedValueOnce(optionPage([propertyPdf]));
  const request = standaloneAgreementSourceRequest({ propertyId: property.id, unitId: firstUnit.id, versionId: unitPdf.id });
  const initial = await resolveStandaloneAgreementSources(optionPage([otherProperty], property), request, read);
  renderForm(initial);

  expect(read.mock.calls).toEqual([
    [{ kind: "units", propertyId: property.id, selectedId: firstUnit.id }],
    [{ kind: "documents", propertyId: property.id, unitId: firstUnit.id, selectedId: unitPdf.id }],
  ]);
  expect(screen.getByLabelText("Property")).toHaveValue(property.id);
  expect(screen.getByLabelText("Rental")).toHaveValue(firstUnit.id);
  expect(screen.getByLabelText("Agreement PDF version")).toHaveValue("");
  expect(screen.getByText("The requested agreement PDF version is unavailable. Choose the current scanned version.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Create signing request" })).toBeDisabled();
});

it("recovers a valid exact document version directly without substituting an option in the browsed page", async () => {
  const read = vi.fn().mockResolvedValueOnce(optionPage([otherUnit], firstUnit)).mockResolvedValueOnce(optionPage([propertyPdf], unitPdf));
  const request = standaloneAgreementSourceRequest({ propertyId: property.id, unitId: firstUnit.id, versionId: unitPdf.id });
  renderForm(await resolveStandaloneAgreementSources(optionPage([otherProperty], property), request, read));

  expect(screen.getByLabelText("Agreement PDF version")).toHaveValue(unitPdf.id);
  expect(screen.getByRole("link", { name: "Download selected PDF" }))
    .toHaveAttribute("href", `/api/v1/documents/${unitPdf.documentId}/download?versionId=${unitPdf.id}`);
  expect(screen.getByRole("checkbox", { name: /I have authority to sign for this rental/ })).not.toBeChecked();
});

it("rejects an inaccessible parent before any child reads", async () => {
  const read = vi.fn();
  const request = standaloneAgreementSourceRequest({ propertyId: otherProperty.id, unitId: firstUnit.id, versionId: unitPdf.id });
  renderForm(await resolveStandaloneAgreementSources(optionPage([property]), request, read));

  expect(read).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Property")).toHaveValue("");
  expect(screen.getByLabelText("Rental")).toBeDisabled();
  expect(screen.getByText("The requested property is unavailable. Choose a property to continue.")).toBeVisible();
});

it("pages a property without replacing the selection and ignores late responses for a different rental", async () => {
  let finishFirstUnit!: (response: Response) => void;
  const fetchOptions = vi.fn()
    .mockResolvedValueOnce(jsonPage([otherProperty], property))
    .mockImplementationOnce(() => new Promise<Response>((resolve) => { finishFirstUnit = resolve; }))
    .mockResolvedValueOnce(jsonPage([propertyPdf]));
  vi.stubGlobal("fetch", fetchOptions);
  renderForm();

  fireEvent.click(screen.getByRole("button", { name: "Load more property options" }));
  await screen.findByRole("option", { name: otherProperty.name });
  expect(screen.getByLabelText("Property")).toHaveValue(property.id);
  expect(JSON.parse(fetchOptions.mock.calls[0][1].body)).toEqual({ organizationId, kind: "properties", query: "", afterId: property.id, selectedId: property.id });
  const rental = screen.getByLabelText("Rental");
  fireEvent.change(rental, { target: { value: firstUnit.id } });
  fireEvent.change(rental, { target: { value: otherUnit.id } });
  await screen.findByRole("option", { name: /Property PDF/ });
  await act(async () => finishFirstUnit(jsonPage([unitPdf])));

  expect(fetchOptions.mock.calls[1][1].signal.aborted).toBe(true);
  expect(screen.queryByRole("option", { name: /Unit PDF/ })).not.toBeInTheDocument();
  expect(screen.getByLabelText("Rental")).toHaveValue(otherUnit.id);
});
