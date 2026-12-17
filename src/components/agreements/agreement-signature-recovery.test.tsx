import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sign: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/agreements/actions", async (original) => ({
  ...await original<typeof import("@/lib/agreements/actions")>(), signAgreementAction: mocks.sign,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));

import { AgreementSignatureForm } from "./agreement-forms";
import type { AgreementSummary } from "@/lib/data/rental-agreements";

const agreementId = "10000000-0000-4000-8000-000000000001";
const sourceVersionId = "10000000-0000-4000-8000-000000000002";
const actorId = "10000000-0000-4000-8000-000000000003";
const consent = { title: "Published disclosure", body: "Existing disclosure.", version: "fixture-consent", route: "/legal/e-sign-consent", effectiveDate: "2026-12-01" };
const agreement: AgreementSummary = {
  agreementId, sourceVersionId, sourceSha256: "a".repeat(64), title: "Original lease", propertyLabel: "Fixture rental", unitLabel: "2B",
  issuedAt: "2026-12-01T00:00:00Z", expiresAt: "2026-12-21T00:00:00Z", signedCount: 2, requiredCount: 3,
  status: "open", iSigned: false, myCapacity: "lessee", applicationLinked: true,
};

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

it("retains the signed name and acknowledgments through a missing response and only replays the exact actor-bound form", async () => {
  mocks.sign.mockRejectedValueOnce(new TypeError("Response interrupted"))
    .mockResolvedValueOnce({ status: "error", message: "Reopen this agreement from your current session." })
    .mockResolvedValueOnce({ status: "success", message: "Your signature was saved.", actorId, agreementId, sourceVersionId, replayed: true });
  render(<AgreementSignatureForm agreement={agreement} consent={consent} actorId={actorId} organizationId={null} surface="participant" />);
  const name = screen.getByLabelText("Full legal name");
  fireEvent.change(name, { target: { value: "Fixture Renter" } });
  for (const checkbox of screen.getAllByRole("checkbox")) fireEvent.click(checkbox);
  const sign = screen.getByRole("button", { name: "Sign agreement" });
  fireEvent.submit(sign.closest("form")!);
  const retry = await screen.findByRole("button", { name: "Retry same signature" });
  await waitFor(() => expect(retry).toHaveFocus());
  expect(screen.getByRole("alert")).toHaveTextContent("The signature could not be confirmed.");
  expect(screen.getByRole("link", { name: "Check saved signature" })).toHaveAttribute("href", `/documents/agreements/${agreementId}`);
  expect(name).toHaveValue("Fixture Renter");
  expect(name).toBeDisabled();
  expect(sign).toBeDisabled();
  for (const checkbox of screen.getAllByRole("checkbox")) {
    expect(checkbox).toBeChecked();
    expect(checkbox).toBeDisabled();
  }

  fireEvent.click(retry);
  await screen.findByText("Reopen this agreement from your current session.");
  expect(sign).toBeDisabled();
  expect(mocks.refresh).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(mocks.sign).toHaveBeenCalledTimes(3);
  const submitted = mocks.sign.mock.calls[0][1];
  expect(mocks.sign.mock.calls[1][1]).toBe(submitted);
  expect(mocks.sign.mock.calls[2][1]).toBe(submitted);
  expect(Object.fromEntries(submitted)).toEqual({ surface: "participant", organizationId: "", expectedActorId: actorId,
    agreementId, versionId: sourceVersionId, sha256: agreement.sourceSha256, consentVersion: consent.version,
    signerName: "Fixture Renter", reviewed: "on", consented: "on", intent: "on",
  });
});
