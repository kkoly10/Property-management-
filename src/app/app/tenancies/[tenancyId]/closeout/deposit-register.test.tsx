import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { TenancyDeposit } from "@/lib/validation/tenancy-deposit";
import { DepositRegister } from "./deposit-register";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const id = (number: number) => `10000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const original = { id: id(6), label: "Original condition photo · version 1", documentId: id(5) };
const newer = { id: id(7), label: "Replacement photo · version 2", documentId: null };
const register: TenancyDeposit = {
  tenancyId: id(1), version: 3, currency: "USD", canManage: true, canUploadEvidence: false, localToday: "2026-12-01",
  obligationMinor: "10000", receivedMinor: "10000", disposedMinor: "2500", heldMinor: "7500",
  entries: [{
    id: id(4), kind: "deduction", version: 3, amountMinor: "2500", effectiveOn: "2026-12-01", reference: "Synthetic deduction",
    detail: null, custodian: null, targetId: null, evidenceVersionId: original.id,
    noticeReference: null, approvalReference: null, remainingMinor: null, corrected: false,
  }],
  evidenceOptions: [newer, original],
};

function show(nextRegister: TenancyDeposit) {
  return render(<DepositRegister register={nextRegister} organizationId={id(2)} property={{ id: id(3), name: "Fixture" }} />);
}

afterEach(cleanup);

it("links to the exact saved evidence when a newer eligible version exists", () => {
  show(register);
  expect(screen.getByRole("link", { name: original.label })).toHaveAttribute("href",
    `/api/v1/documents/${original.documentId}/download?versionId=${original.id}`);
  expect(screen.queryByRole("link", { name: newer.label })).not.toBeInTheDocument();
});

it("keeps the original historical identifier when there is no eligible original", () => {
  show({ ...register, evidenceOptions: [newer], canManage: false });
  expect(screen.getByText(`Evidence ${original.id}`)).toBeVisible();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});

it("preserves the existing label without guessing a link against an older schema", () => {
  show({ ...register, evidenceOptions: [{ id: original.id, label: original.label }] });
  expect(screen.getByText(`Evidence ${original.label}`)).toBeVisible();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
});
