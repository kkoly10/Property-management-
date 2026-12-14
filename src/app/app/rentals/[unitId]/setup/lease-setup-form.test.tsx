import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { webcrypto } from "node:crypto";
const mocks = vi.hoisted(() => ({ refresh: vi.fn(), upload: vi.fn(), fetch: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: mocks.refresh }) }));
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl: mocks.upload }) } }) }));
import { LeaseSetupForm } from "./lease-setup-form";
import { leaseFixture, activationFixture, leaseActor, leaseOrg, leaseUnit, agreementVersion, agreementDoc } from "@/lib/validation/homeowner-lease.fixture";
import { leaseActivationActorHeader, leaseActivationReceiptHeader, leaseActivationRejectionHeader } from "@/lib/validation/homeowner-lease";
import type { LeaseSetupState } from "@/lib/homeowner/lease-state";
const okay = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
const signedReceipt = (body: unknown = activationFixture(), revision = 4) => new Response(JSON.stringify(body), {
  status: 201, headers: { [leaseActivationReceiptHeader]: `${leaseFixture().setupId}.${revision}` },
});
const rejection = () => new Response(JSON.stringify({ error: "The reviewed setup changed." }), {
  status: 409, headers: { [leaseActivationRejectionHeader]: "true" },
});
const form = (initial = leaseFixture(), actorId = leaseActor) =>
  <LeaseSetupForm organizationId={leaseOrg} unitId={leaseUnit} actorId={actorId} initial={initial} disabled={false} />;
const mount = (initial = leaseFixture()) => render(form(initial));
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("fetch", mocks.fetch); mocks.upload.mockResolvedValue({ error: null }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
async function review() {
  fireEvent.click(screen.getByRole("button", { name: "Save and review rental" }));
  await screen.findByRole("heading", { name: "Review before activation" });
}
function confirm() {
  fireEvent.click(screen.getByRole("checkbox", { name: /required parties have signed/ }));
  fireEvent.click(screen.getByRole("checkbox", { name: /checked the opening balance/ }));
}
describe("signed rental recovery", () => {
  it("loads saved renter data and requires both confirmations before activation", async () => {
    mocks.fetch.mockResolvedValue(okay({ ...leaseFixture(), revision: 4 })); mount();
    expect(screen.getByLabelText("First name — renter 1")).toHaveValue("Jamie");
    await review();
    expect(screen.getByRole("button", { name: "Confirm and activate signed rental" })).toBeDisabled();
    confirm(); expect(screen.getByRole("button", { name: "Confirm and activate signed rental" })).toBeEnabled();
  });
  it("searches and pages signed versions while retaining the selected copy and draft edits", async () => {
    const initial = leaseFixture();
    const nextId = "33333333-3333-4333-8333-333333333333";
    const older = { ...initial.documents[0], filename: "Older signed copy.pdf", documentId: nextId,
      versionId: "44444444-4444-4444-8444-444444444444" };
    mocks.fetch.mockResolvedValueOnce(okay({ items: [older], total: 26, nextId }))
      .mockResolvedValueOnce(okay({ items: [], total: 26, nextId: null }));
    mount(initial);
    fireEvent.change(screen.getByLabelText("Rent amount (USD)"), { target: { value: "1500" } });
    fireEvent.change(screen.getByLabelText("Find an uploaded agreement"), { target: { value: "older" } });
    fireEvent.click(screen.getByRole("button", { name: "Search agreements" }));
    await screen.findByRole("option", { name: /older signed copy/i });
    const selection = screen.getByLabelText("Select the uploaded signed copy");
    expect(selection).toHaveValue(agreementVersion);
    fireEvent.change(selection, { target: { value: older.versionId } });
    fireEvent.click(screen.getByRole("button", { name: "Next agreements" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Next agreements" })).toBeNull());
    expect(selection).toHaveValue(older.versionId);
    expect(screen.getByLabelText("Rent amount (USD)")).toHaveValue("1500");
    expect(JSON.parse(String(mocks.fetch.mock.calls[1][1].body))).toMatchObject({ setupId: initial.setupId, query: "older", afterId: nextId });
  });
  it("retains the same activation after a lost response and a subsequent definite refusal", async () => {
    mocks.fetch.mockResolvedValueOnce(okay({ ...leaseFixture(), revision: 4 }))
      .mockRejectedValueOnce(new TypeError("Network interrupted")).mockResolvedValueOnce(rejection()).mockResolvedValueOnce(signedReceipt());
    mount(); await review(); confirm(); fireEvent.click(screen.getByRole("button", { name: "Confirm and activate signed rental" }));
    const retry = await screen.findByRole("button", { name: "Retry same activation" });
    expect(screen.getByLabelText("Rent amount (USD)")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Load saved version" })).toBeDisabled();
    const readback = screen.getByRole("link", { name: "Check the saved rental (opens in a new tab)" });
    expect(readback).toHaveAttribute("href", `/app/rentals/${leaseUnit}/setup?setupId=${leaseFixture().setupId}`);
    expect(readback).toHaveAttribute("target", "_blank");
    fireEvent.click(retry);
    await waitFor(() => expect(retry).toBeEnabled());
    expect(screen.getByRole("alert")).toHaveTextContent("Activation could not be confirmed.");
    expect(screen.getByRole("checkbox", { name: /required parties have signed/ })).toBeChecked();
    fireEvent.click(retry); await screen.findByRole("heading", { name: "Your signed rental is set up" });
    expect(mocks.fetch).toHaveBeenCalledTimes(4);
    const [, submitted] = mocks.fetch.mock.calls[1];
    expect(mocks.fetch.mock.calls[2]).toEqual(mocks.fetch.mock.calls[1]);
    expect(mocks.fetch.mock.calls[3]).toEqual(mocks.fetch.mock.calls[1]);
    expect(submitted.headers[leaseActivationActorHeader]).toBe(leaseActor);
    expect(JSON.parse(submitted.body)).toEqual({ organizationId: leaseOrg, unitId: leaseUnit, setupId: leaseFixture().setupId,
      expectedRevision: 4, openingConfirmed: true, agreementConfirmed: true });
  });
  it.each([
    ["wrong saved revision", () => signedReceipt(activationFixture(), 5)],
    ["wrong PDF", () => signedReceipt({ ...activationFixture(), documentVersionId: agreementDoc })],
    ["wrong first charge date", () => signedReceipt({ ...activationFixture(), firstChargeDueDate: "2026-12-01" })],
    ["invalid receipt", () => signedReceipt({})],
  ])("keeps a 201 with %s uncertain and refuses replay when the actor changes", async (_name, invalidReceipt) => {
    mocks.fetch.mockResolvedValueOnce(okay({ ...leaseFixture(), revision: 4 })).mockResolvedValueOnce(invalidReceipt());
    const mounted = mount();
    await review(); confirm(); fireEvent.click(screen.getByRole("button", { name: "Confirm and activate signed rental" }));
    expect(await screen.findByRole("button", { name: "Retry same activation" })).toBeEnabled();
    expect(mocks.refresh).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Your signed rental is set up" })).toBeNull();
    mounted.rerender(form(leaseFixture(), leaseUnit));
    expect(screen.getByRole("button", { name: "Retry same activation" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: "Check the saved rental (opens in a new tab)" })).toBeNull();
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
  it("allows fresh review after a definite first rejection", async () => {
    mocks.fetch.mockResolvedValueOnce(okay({ ...leaseFixture(), revision: 4 }))
      .mockResolvedValueOnce(rejection()).mockResolvedValueOnce(okay({ ...leaseFixture(), revision: 5 }));
    mount(); await review(); confirm(); fireEvent.click(screen.getByRole("button", { name: "Confirm and activate signed rental" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The reviewed setup changed.");
    expect(screen.getByRole("button", { name: "Load saved version" })).toBeEnabled();
    expect(screen.getByLabelText("Rent amount (USD)")).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Retry same activation" })).toBeNull();
    await review();
    expect(screen.getByRole("checkbox", { name: /required parties have signed/ })).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Confirm and activate signed rental" })).toBeDisabled();
  });
  it("finishes a successful first activation through the original saved setup route", async () => {
    mocks.fetch.mockResolvedValueOnce(okay({ ...leaseFixture(), revision: 4 })).mockResolvedValueOnce(signedReceipt());
    mount(); await review(); confirm();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and activate signed rental" }));
    await screen.findByRole("heading", { name: "Your signed rental is set up" });
    expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith(`/app/rentals/${leaseUnit}/setup?setupId=${leaseFixture().setupId}`);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
  it("reads back the exact setup already activated elsewhere when checking scan status while idle", async () => {
    mocks.fetch.mockResolvedValueOnce(okay({ ...leaseFixture(), status: "activated", result: activationFixture() }));
    mount(); fireEvent.click(screen.getByRole("button", { name: "Check scan status" }));
    await screen.findByRole("heading", { name: "Your signed rental is set up" });
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith(
      `/api/v1/homeowner-lease-setups?organizationId=${leaseOrg}&unitId=${leaseUnit}&setupId=${leaseFixture().setupId}`, { cache: "no-store" },
    );
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it("ignores an earlier scan response arriving during uncertain bound activation", async () => {
    let finishScan: ((response: Response) => void) | undefined;
    const delayedScan = new Promise<Response>((resolve) => { finishScan = resolve; });
    mocks.fetch.mockReturnValueOnce(delayedScan).mockResolvedValueOnce(okay({ ...leaseFixture(), revision: 4 }))
      .mockRejectedValueOnce(new TypeError("Lost activation response"));
    mount(); fireEvent.click(screen.getByRole("button", { name: "Check scan status" }));
    await review(); confirm();
    fireEvent.click(screen.getByRole("button", { name: "Confirm and activate signed rental" }));
    const retry = await screen.findByRole("button", { name: "Retry same activation" });
    await act(async () => {
      finishScan?.(okay({ ...leaseFixture(), status: "activated", result: activationFixture() }));
      await delayedScan;
    });
    expect(retry).toBeEnabled();
    expect(screen.queryByRole("heading", { name: "Your signed rental is set up" })).toBeNull();
  });
  it("retries an ambiguous save without changing its identifier or payload", async () => {
    mocks.fetch.mockRejectedValueOnce(new TypeError("Save interrupted")).mockResolvedValueOnce(okay({ ...leaseFixture(), revision: 4 }));
    mount(); fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    fireEvent.click(await screen.findByRole("button", { name: "Retry same save" }));
    await screen.findByText("Draft saved. You can continue from another device.");
    expect(mocks.fetch.mock.calls[1][1].body).toBe(mocks.fetch.mock.calls[0][1].body);
    expect(mocks.fetch.mock.calls[1][1].headers["idempotency-key"]).toBe(mocks.fetch.mock.calls[0][1].headers["idempotency-key"]);
  });
  it("localizes the same Spanish save and recovery while retaining the exact Canadian lease draft", async () => {
    const initial = { ...leaseFixture(), currency: "CAD" as const };
    mocks.fetch.mockRejectedValueOnce(new TypeError("Save interrupted")).mockResolvedValueOnce(okay({
      ...initial, revision: 4, draft: { ...initial.draft!, rentAmount: "1450.25" },
    }));
    render(<LeaseSetupForm organizationId={leaseOrg} unitId={leaseUnit} actorId={leaseActor} initial={initial} disabled={false} locale="es-MX" />);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Nombre — inquilino 1")).toHaveValue("Jamie");
    expect(screen.getByRole("option", { name: "signed.pdf — Pasó el análisis" })).toBeVisible();
    const rent = screen.getByLabelText("Monto de la renta (CAD)");
    fireEvent.change(rent, { target: { value: "1450.25" } });
    fireEvent.click(screen.getByRole("button", { name: "Guarda el borrador" }));
    const retry = await screen.findByRole("button", { name: "Reintenta guardar el mismo borrador" });
    expect(screen.getByRole("alert")).toHaveTextContent("No se pudo confirmar el guardado.");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveFocus());
    fireEvent.click(retry);
    await screen.findByText("Se guardó el borrador. Puedes continuar desde otro dispositivo.");
    expect(mocks.fetch.mock.calls[1][1]).toEqual(mocks.fetch.mock.calls[0][1]);
    expect(JSON.parse(mocks.fetch.mock.calls[1][1].body)).toMatchObject({
      organizationId: leaseOrg, unitId: leaseUnit, setupId: initial.setupId, expectedRevision: initial.revision,
      draft: { rentAmount: "1450.25", documentVersionId: agreementVersion },
    });
    expect(screen.getByLabelText("Monto de la renta (CAD)")).toHaveValue("1450.25");
  });
  it("reloads the server revision rather than overwriting a competing tab", async () => {
    mocks.fetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: "This setup changed in another tab." }), { status: 409 }))
      .mockResolvedValueOnce(okay({ ...leaseFixture(), revision: 8, draft: { ...leaseFixture().draft!, rentAmount: "1500" } }));
    mount(); fireEvent.click(screen.getByRole("button", { name: "Save draft" })); await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Load saved version" }));
    await waitFor(() => expect(screen.getByLabelText("Rent amount (USD)")).toHaveValue("1500"));
  });
  it("recovers a finalized upload saved on another device without transferring it again", async () => {
    const initial = leaseFixture(); initial.draft = { ...initial.draft!, documentVersionId: "", upload: { grantId: initial.setupId!, checksum: "a".repeat(64), filename: "signed.pdf", finalizeKey: initial.setupId! } };
    mocks.fetch.mockImplementation(async (url: string) => url.endsWith("/finalize") ? okay({ documentId: agreementDoc, versionId: agreementVersion }) : okay({ ...leaseFixture(), revision: 4 }));
    mount(initial); fireEvent.click(screen.getByRole("button", { name: "Finish upload verification" }));
    await screen.findByText(/Agreement received/); expect(mocks.upload).not.toHaveBeenCalled();
    expect(JSON.parse(mocks.fetch.mock.calls[1][1].body).draft.upload).toBeNull();
  });
  it("uses the updated draft revision for the post-upload save", async () => {
    vi.stubGlobal("crypto", webcrypto);
    const revisions: number[] = []; let current: LeaseSetupState = leaseFixture();
    mocks.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith("upload-grants")) return okay({ grantId: current.setupId, uploadUrl: "https://local.example/storage/upload?token=test-token", storagePath: "test/agreement.pdf" });
      if (url.endsWith("/finalize")) return okay({ documentId: agreementDoc, versionId: agreementVersion });
      if (init?.method === "POST") { const body = JSON.parse(String(init.body)); revisions.push(body.expectedRevision); current = { ...current, revision: body.expectedRevision + 1, draft: body.draft }; }
      return okay(current);
    });
    mount(); const file = new File(["test bytes"], "signed.pdf", { type: "application/pdf" });
    Object.defineProperty(file, "arrayBuffer", { value: async () => new TextEncoder().encode("test bytes").buffer });
    fireEvent.change(screen.getByLabelText("Upload a signed agreement"), { target: { files: [file] } });
    fireEvent.click(screen.getByRole("button", { name: "Upload agreement securely" }));
    await screen.findByText(/Agreement received/); expect(revisions).toEqual([3, 4]);
    expect(mocks.upload).toHaveBeenCalledTimes(1);
  });
});
