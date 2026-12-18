import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import SignDocumentPage from "./page";
import SignatureCertificatePage from "../certificate/page";

const { signable, certificate, redirect } = vi.hoisted(() => ({
  signable: vi.fn(), certificate: vi.fn(), redirect: vi.fn((to: string) => { throw new Error(`redirect:${to}`); }),
}));
vi.mock("@/lib/data/signatures", () => ({ getSignableDelivery: signable, getSignatureCertificate: certificate }));
vi.mock("next/navigation", () => ({ redirect, useRouter: () => ({ replace: vi.fn() }) }));

const deliveryId = "e2000000-0000-4000-8000-000000000021";
const params = Promise.resolve({ deliveryId });

beforeEach(() => {
  vi.clearAllMocks();
  signable.mockResolvedValue({ mode: "missing" });
  certificate.mockResolvedValue({ mode: "missing" });
});
afterEach(cleanup);

it.each([
  { from: undefined, back: "/documents" },
  { from: "owner", back: "/owner/documents" },
])("returns a signer to their own document list (from=$from)", async ({ from, back }) => {
  render(await SignDocumentPage({ params, searchParams: Promise.resolve({ from }) }));
  expect(screen.getByRole("link", { name: "Documents" })).toHaveAttribute("href", back);
  cleanup();

  render(await SignatureCertificatePage({ params, searchParams: Promise.resolve({ from }) }));
  expect(screen.getByRole("link", { name: "Documents" })).toHaveAttribute("href", back);
});

it("keeps an owner in the owner portal when the document is already signed", async () => {
  signable.mockResolvedValue({ mode: "ready", delivery: { alreadySignedId: "sig-1" } });
  await expect(SignDocumentPage({ params, searchParams: Promise.resolve({ from: "owner" }) }))
    .rejects.toThrow(`redirect:/documents/${deliveryId}/certificate?from=owner`);
});
