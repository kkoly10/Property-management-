import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { issueApplicationAgreementAction, type AgreementIssueResult } from "@/lib/agreements/actions";
import { AgreementIssueForm } from "./agreement-forms";

const navigation = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => navigation, usePathname: () => "/app/agreements/test-agreement" }));
vi.mock("@/lib/agreements/actions", () => ({
  issueApplicationAgreementAction: vi.fn(),
  closeAgreementAction: vi.fn(), signAgreementAction: vi.fn(),
}));
vi.mock("@/lib/agreements/filing-actions", () => ({ fileAgreementAction: vi.fn() }));

const unitId = "10000000-0000-4000-8000-000000000001";
const propertyId = "20000000-0000-4000-8000-000000000002";
const organizationId = "30000000-0000-4000-8000-000000000003";
const actorId = "30000000-0000-4000-8000-000000000023";
const applicationId = "40000000-0000-4000-8000-000000000004";
const setupId = "50000000-0000-4000-8000-000000000005";
const agreementId = "60000000-0000-4000-8000-000000000006";
const versionId = "70000000-0000-4000-8000-000000000007";
const otherUnit = "80000000-0000-4000-8000-000000000008";
const documentId = "90000000-0000-4000-8000-000000000009";
const secondFile = { documentId: "90000000-0000-4000-8000-000000000010", id: "70000000-0000-4000-8000-000000000011" };
const replacedVersionId = "70000000-0000-4000-8000-000000000012";

const file = { title: "Selected PDF", filename: "lease.pdf", version: 1, propertyId, unitId, id: versionId, documentId };
const options = {
  mfaVerified: true, units: [{ id: unitId, propertyId, code: "101", property: "Fixture rental" }],
  documents: [file, { ...file, ...secondFile }, { ...file, id: otherUnit, unitId: otherUnit, title: "Other rental PDF" }],
};
const application = {
  applicationId, setupId, unitId, applicationVersion: 3, setupRevision: 9, agreementId: null,
  name: "Verified Applicant", email: "verified@example.test",
  terms: { startDate: "2027-02-01", endDate: "2028-01-31", rentAmount: "1500", rentFrequency: "monthly",
    firstChargeDueDate: "2027-02-01", openingBalance: "0", currency: "USD" as const },
};
const props = { organizationId, actorId, agreementId, options, application };
const versionPicker = () => screen.getByLabelText("Agreement PDF version");
const days = () => screen.getByLabelText("Days to sign");
const authority = () => screen.getByRole("checkbox", { name: /I have authority to sign/ });
const terms = () => screen.getByRole("checkbox", { name: /The lease terms above match this PDF/ });
const pdfLink = () => screen.getByRole("link", { name: "Download selected PDF" });
const approve = () => {
  fireEvent.click(authority());
  fireEvent.click(terms());
};

afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("pins the prepared rental and displays the applicant without editable signer fields", () => {
  const { container } = render(<AgreementIssueForm {...props} />);

  expect(screen.getByText("Verified Applicant · verified@example.test")).toBeInTheDocument();
  expect(screen.queryByLabelText("Renter email addresses")).toBeNull();
  expect(screen.queryByLabelText("Rental")).toBeNull();
  expect(screen.queryByRole("option", { name: /Other rental PDF/ })).toBeNull();
  fireEvent.change(versionPicker(), { target: { value: versionId } });
  const form = container.querySelector("form");
  expect(form).not.toBeNull();
  const values = new FormData(form!);
  expect(values.get("applicationId")).toBe(applicationId);
  expect(values.get("expectedActorId")).toBe(actorId);
  expect(values.get("applicationVersion")).toBe("3");
  expect(values.get("setupId")).toBe(setupId);
  expect(values.get("setupRevision")).toBe("9");
  expect(values.get("versionId")).toBe(versionId);
  expect(values.has("emails")).toBe(false);
  expect(values.has("unitId")).toBe(false);
});

it("uses the exact selected download and requires fresh confirmations when the choice changes", () => {
  const { rerender } = render(<AgreementIssueForm {...props} />);

  expect(screen.queryByRole("link", { name: "Download selected PDF" })).not.toBeInTheDocument();
  fireEvent.change(days(), { target: { value: "8" } });
  fireEvent.change(versionPicker(), { target: { value: versionId } });
  expect(pdfLink()).toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${versionId}`);
  approve();

  rerender(<AgreementIssueForm {...props} options={{ ...options }} />);
  expect(authority()).toBeChecked();
  expect(terms()).toBeChecked();

  fireEvent.change(versionPicker(), { target: { value: secondFile.id } });
  expect(pdfLink()).toHaveAttribute("href", `/api/v1/documents/${secondFile.documentId}/download?versionId=${secondFile.id}`);
  expect(authority()).not.toBeChecked();
  expect(terms()).not.toBeChecked();
  expect(days()).toHaveValue(8);
});

it("keeps the exact eligible PDF and signing window when the reviewed application or setup changes", () => {
  const { rerender } = render(<AgreementIssueForm {...props} />);
  fireEvent.change(days(), { target: { value: "10" } });
  fireEvent.change(versionPicker(), { target: { value: versionId } });
  approve();

  const revisedSetup = { ...application, setupRevision: 10, terms: { ...application.terms, rentAmount: "1575" } };
  rerender(<AgreementIssueForm {...props} application={revisedSetup} />);
  expect(screen.getByText(/1575 USD/)).toBeInTheDocument();
  expect(versionPicker()).toHaveValue(versionId);
  expect(days()).toHaveValue(10);
  expect(authority()).not.toBeChecked();
  expect(terms()).not.toBeChecked();
  approve();

  rerender(<AgreementIssueForm {...props} application={{ ...revisedSetup, applicationVersion: 4 }} />);
  expect(versionPicker()).toHaveValue(versionId);
  expect(days()).toHaveValue(10);
  expect(authority()).not.toBeChecked();
  expect(terms()).not.toBeChecked();
});

it("requires a new selection if the same document receives a replacement version", () => {
  const { rerender } = render(<AgreementIssueForm {...props} />);
  fireEvent.change(days(), { target: { value: "9" } });
  fireEvent.change(versionPicker(), { target: { value: versionId } });
  approve();

  rerender(<AgreementIssueForm {...props} options={{ ...options, documents: [{ ...file, id: replacedVersionId, version: 2 }] }} />);
  expect(versionPicker()).toHaveValue("");
  expect(screen.queryByRole("link", { name: "Download selected PDF" })).not.toBeInTheDocument();
  expect(authority()).not.toBeChecked();
  expect(terms()).not.toBeChecked();
  expect(days()).toHaveValue(9);
  expect(screen.getByRole("button", { name: "Send agreement for signature" })).toBeDisabled();

  fireEvent.change(versionPicker(), { target: { value: replacedVersionId } });
  expect(pdfLink()).toHaveAttribute("href", `/api/v1/documents/${documentId}/download?versionId=${replacedVersionId}`);
});

it("retains the signing window through an empty source result and does not restore a lost selection", () => {
  const { rerender } = render(<AgreementIssueForm {...props} />);
  fireEvent.change(days(), { target: { value: "11" } });
  fireEvent.change(versionPicker(), { target: { value: versionId } });
  approve();

  rerender(<AgreementIssueForm {...props} options={{ ...options, documents: [] }} />);
  expect(screen.queryByLabelText("Agreement PDF version")).not.toBeInTheDocument();
  rerender(<AgreementIssueForm {...props} />);

  expect(versionPicker()).toHaveValue("");
  expect(days()).toHaveValue(11);
  expect(authority()).not.toBeChecked();
  expect(terms()).not.toBeChecked();
});

it("keeps the exact submitted fields immutable while the signing request is pending", async () => {
  const receipt = Promise.withResolvers<AgreementIssueResult>();
  const action = vi.mocked(issueApplicationAgreementAction);
  action.mockImplementationOnce(() => receipt.promise);
  const { container } = render(<AgreementIssueForm {...props} />);
  fireEvent.change(days(), { target: { value: "9" } });
  fireEvent.change(versionPicker(), { target: { value: versionId } });
  approve();
  fireEvent.submit(container.querySelector("form")!);

  expect(action.mock.lastCall?.[0].get("versionId")).toBe(versionId);
  expect(action.mock.lastCall?.[0].get("validDays")).toBe("9");
  for (const field of [versionPicker(), days(), authority(), terms(), screen.getByRole("button", { name: /Saving signing request/ })]) {
    expect(field).toBeDisabled();
  }
  await act(async () => receipt.resolve({ status: "error", message: "The agreement PDF is unavailable or changed." }));
  expect(screen.getByRole("alert")).toHaveTextContent("The agreement PDF is unavailable or changed.");
  expect(versionPicker()).toBeEnabled();
  expect(days()).toHaveValue(9);
});

it("recovers the original captured application request after a lost response and a refused retry", async () => {
  const action = vi.mocked(issueApplicationAgreementAction);
  action.mockRejectedValueOnce(new TypeError("Transport closed"))
    .mockResolvedValueOnce({ status: "error", message: "Verify with your authenticator, then try again." })
    .mockResolvedValueOnce({ status: "success", agreementId });
  const { container, rerender } = render(<AgreementIssueForm {...props} />);
  fireEvent.change(days(), { target: { value: "9" } });
  fireEvent.change(versionPicker(), { target: { value: versionId } });
  approve();
  fireEvent.submit(container.querySelector("form")!);

  expect(await screen.findByRole("alert")).toHaveTextContent("The signing request could not be confirmed.");
  expect(screen.getByRole("link", { name: "Check signing request" })).toHaveAttribute("href", `/app/agreements/${agreementId}`);
  await waitFor(() => expect(screen.getByRole("button", { name: "Retry same signing request" })).toHaveFocus());
  expect(versionPicker()).toBeDisabled();

  rerender(<AgreementIssueForm {...props} agreementId={replacedVersionId}
    application={{ ...application, setupRevision: 10 }} options={{ ...options, documents: [] }} />);
  fireEvent.submit(container.querySelector("form")!);
  expect(action).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Retry same signing request" }));
  expect(await screen.findByText(/latest retry was rejected/i)).toHaveTextContent("Verify with your authenticator");
  expect(versionPicker()).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retry same signing request" }));
  expect(await screen.findByText("Signing request confirmed.")).toBeVisible();
  expect(navigation.push).toHaveBeenCalledExactlyOnceWith(`/app/agreements/${agreementId}`);
  for (const [request] of action.mock.calls) {
    expect(Object.fromEntries(request)).toEqual({ organizationId, expectedActorId: actorId, agreementId, applicationId, setupId,
      applicationVersion: "3", setupRevision: "9", versionId, validDays: "9", authority: "on", termsConfirmed: "on" });
  }
});
