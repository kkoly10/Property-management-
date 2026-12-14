import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FileImportedAgreementForm } from "./imported-agreement-form";

vi.mock("@/lib/tenancies/imported-agreement-action", () => ({ attachImportedAgreementAction: vi.fn() }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const choice = (versionId: string, documentId?: string) => ({
  versionId, title: "Signed agreement", version: 1, filename: "signed.pdf",
  reviewHref: documentId ? `/api/v1/documents/${documentId}/download?versionId=${versionId}` : undefined,
});
const first = choice("30000000-0000-4000-8000-000000000003", "40000000-0000-4000-8000-000000000004");
const second = choice("50000000-0000-4000-8000-000000000005", "60000000-0000-4000-8000-000000000006");
const unavailable = choice("70000000-0000-4000-8000-000000000007");
const filing = (selectedVersionId: string) => <FileImportedAgreementForm organizationId={organizationId}
  tenancyId={tenancyId} choices={[first, second, unavailable]} selectedVersionId={selectedVersionId}
  reloadSearch={`agreementQuery=signed&agreementVersion=${first.versionId}`} />;
const approval = () => screen.getByRole("checkbox", { name: /this is the signed lease for the household/ });
const download = () => screen.queryByRole("link", { name: "Review selected signed PDF" });
const file = () => screen.getByRole("button", { name: "File signed PDF" });

afterEach(cleanup);

it("binds the exact pre-filing review to the selected copy and clears attestation after every selection change", () => {
  render(filing(first.versionId));
  expect(download()).toHaveAttribute("href", first.reviewHref);
  expect(download()).toHaveAttribute("target", "_blank");
  expect(file()).toBeDisabled();
  fireEvent.click(approval());
  expect(file()).toBeEnabled();
  fireEvent.change(screen.getByRole("combobox", { name: "Scanned signed agreement" }), { target: { value: second.versionId } });
  expect(download()).toHaveAttribute("href", second.reviewHref);
  expect(approval()).not.toBeChecked();
  expect(file()).toBeDisabled();
  fireEvent.change(screen.getByRole("combobox", { name: "Scanned signed agreement" }), { target: { value: first.versionId } });
  expect(approval()).not.toBeChecked();
});

it("keeps an unavailable selection visible and blocks filing until exact review is available", () => {
  render(filing(unavailable.versionId));
  expect(screen.getByRole("combobox", { name: "Scanned signed agreement" })).toHaveValue(unavailable.versionId);
  expect(screen.getByRole("status")).toHaveTextContent("The selected PDF is unavailable for review.");
  expect(screen.getByRole("link", { name: "Reload agreement choices" })).toHaveAttribute("href",
    `/app/tenancies/${tenancyId}/move-in?agreementQuery=signed&agreementVersion=${unavailable.versionId}`);
  expect(download()).toBeNull();
  expect(approval()).toBeDisabled();
  expect(file()).toBeDisabled();
});

it("starts a fresh scoped selection without carrying the previous attestation through a requery", () => {
  const mounted = render(<div key="before">{filing(first.versionId)}</div>);
  fireEvent.click(approval());
  expect(file()).toBeEnabled();
  mounted.rerender(<div key="after">{filing(second.versionId)}</div>);
  expect(download()).toHaveAttribute("href", second.reviewHref);
  expect(approval()).not.toBeChecked();
  expect(file()).toBeDisabled();
});
