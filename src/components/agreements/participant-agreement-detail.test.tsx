import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ read: vi.fn(), consent: vi.fn() }));
vi.mock("@/lib/data/rental-agreements", () => ({ getRentalAgreement: mocks.read }));
vi.mock("@/lib/data/signatures", () => ({ resolveEsignConsent: mocks.consent }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { AgreementDetail } from "./agreement-pages";

const agreementId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000003";
const sourceVersionId = "10000000-0000-4000-8000-000000000002";
const sourceSha256 = "a".repeat(64);
const consent = { title: "Published electronic-signature disclosure", body: "The exact published disclosure.", version: "esign_consent@fixture#123", route: "/legal/e-sign-consent", effectiveDate: "2026-12-01" };
const agreement = {
  agreementId, sourceVersionId, sourceSha256, title: "Operator's exact lease title", propertyLabel: "Fixture property", unitLabel: "2B",
  status: "open", expiresAt: "2027-01-01T11:30:00.000Z", signedCount: 1, requiredCount: 2,
  applicationLinked: true, iSigned: false, myCapacity: "lessee",
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.read.mockResolvedValue({ mode: "ready", agreement, organizationId: null, actorId });
  mocks.consent.mockReturnValue(consent);
});
afterEach(cleanup);

it("uses a Spanish review shell around the exact supplied PDF and English disclosure and confirmations", async () => {
  render(await AgreementDetail({ surface: "participant", agreementId, locale: "es-MX" }));
  expect(mocks.read).toHaveBeenCalledExactlyOnceWith("participant", agreementId);
  expect(screen.getByRole("heading", { name: agreement.title }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("link", { name: "Descarga el PDF del contrato" }))
    .toHaveAttribute("href", `/api/v1/rental-agreements/${agreementId}/artifacts?surface=participant&kind=source`);
  expect(screen.getByRole("link", { name: "Volver a los contratos de arrendamiento" })).toHaveAttribute("href", "/documents/agreements?lang=es-MX");
  expect(screen.getByText(consent.body).parentElement).toHaveAttribute("lang", "en-US");
  const signer = screen.getByLabelText("Nombre legal completo");
  expect(signer).toBeRequired();
  const form = signer.closest("form");
  const fields = new FormData(form!);
  expect(fields.get("agreementId")).toBe(agreementId);
  expect(fields.get("expectedActorId")).toBe(actorId);
  expect(fields.get("versionId")).toBe(sourceVersionId);
  expect(fields.get("sha256")).toBe(sourceSha256);
  expect(fields.get("consentVersion")).toBe(consent.version);
  for (const text of [/I have read this version/, /I consent to the use/, /I intend my electronic signature/]) {
    const checkbox = screen.getByRole("checkbox", { name: text });
    expect(checkbox).toBeRequired();
    expect(checkbox).not.toBeChecked();
    expect(checkbox.closest("label")).toHaveAttribute("lang", "en-US");
  }
});

it("keeps a blocked Spanish reader without signing or PDF controls", async () => {
  mocks.read.mockResolvedValue({ mode: "missing" });
  render(await AgreementDetail({ surface: "participant", agreementId, locale: "es-MX" }));
  expect(screen.getByText("Este contrato no está disponible para tu cuenta.")).toBeVisible();
  expect(screen.queryByRole("link", { name: "Descarga el PDF del contrato" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Firma el contrato" })).toBeNull();
});
