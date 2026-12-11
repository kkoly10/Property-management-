import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ReservationReleaseForm } from "./reservation-release-form";

const { release, refresh } = vi.hoisted(() => ({ release: vi.fn(), refresh: vi.fn() }));
vi.mock("@/lib/tenancies/move-in-action", () => ({ releaseReservationAction: release }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const tenancyId = "10000000-0000-4000-8000-000000000001";
const organizationId = "20000000-0000-4000-8000-000000000002";
const actorId = "30000000-0000-4000-8000-000000000003";
const operationId = "40000000-0000-4000-8000-000000000004";
const reference = "Approved cancellation 42";
const receipt = { tenancyId, releasedAt: "2026-12-11T15:23:46.123456+00:00", replayed: true };
const exactRecord = `/app/tenancies/${tenancyId}/move-in#reservation-release`;

afterEach(() => { cleanup(); vi.resetAllMocks(); });

function submitRelease() {
  render(<ReservationReleaseForm organizationId={organizationId} actorId={actorId} tenancyId={tenancyId} version={2} operationId={operationId} />);
  const input = screen.getByLabelText("Cancellation record reference");
  const confirmed = screen.getByRole("checkbox", { name: /I have authority to record this cancellation/ });
  const button = screen.getByRole("button", { name: "Release reservation", exact: true });
  fireEvent.change(input, { target: { value: reference } });
  fireEvent.click(confirmed);
  fireEvent.click(button);
  return { input, confirmed, button };
}

it("locks the original confirmation and retries the exact release after a lost response and a denied retry", async () => {
  release.mockRejectedValueOnce(new TypeError("Connection lost"))
    .mockResolvedValueOnce({ status: "error", message: "Verify with multi-factor authentication before releasing this reservation." })
    .mockResolvedValueOnce({ status: "success", receipt });
  const { input, confirmed, button } = submitRelease();
  const retry = await screen.findByRole("button", { name: "Retry same release" });
  await waitFor(() => expect(retry).toHaveFocus());
  expect(input).toHaveValue(reference);
  expect(confirmed).toBeChecked();
  for (const control of [input, confirmed, button]) expect(control).toBeDisabled();
  expect(screen.getByRole("link", { name: "Check reservation record" })).toHaveAttribute("href", exactRecord);
  expect(screen.getByRole("link", { name: "Check reservation record" })).toHaveAttribute("target", "_blank");

  const original: FormData = release.mock.calls[0][0];
  expect(Object.fromEntries(original)).toEqual({ organizationId, expectedActorId: actorId, tenancyId, operationId,
    expectedVersion: "2", evidenceReference: reference, confirmed: "on" });
  fireEvent.click(retry);
  expect(await screen.findByText(/The latest retry was rejected/)).toBeVisible();
  expect(input).toBeDisabled();
  fireEvent.click(retry);
  expect(await screen.findByRole("link", { name: "Open saved release" })).toHaveAttribute("href", exactRecord);
  expect(release.mock.calls).toHaveLength(3);
  expect(release.mock.calls[1][0]).toBe(original);
  expect(release.mock.calls[2][0]).toBe(original);
  expect(refresh).toHaveBeenCalledOnce();
});

it("retains the original form after a receipt for another reservation", async () => {
  release.mockResolvedValue({ status: "success", receipt: { ...receipt, tenancyId: organizationId } });
  const { input, button } = submitRelease();
  expect(await screen.findByText("The reservation release could not be confirmed.")).toBeVisible();
  expect(input).toHaveValue(reference);
  expect(button).toBeDisabled();
  expect(refresh).not.toHaveBeenCalled();
});

it("preserves the filled form after a definite initial financial refusal", async () => {
  release.mockResolvedValue({ status: "error", message: "The reservation requires a financial review." });
  const { input, confirmed, button } = submitRelease();
  expect(await screen.findByRole("alert")).toHaveTextContent("The reservation requires a financial review.");
  expect(input).toHaveValue(reference);
  expect(confirmed).toBeChecked();
  expect(button).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Retry same release" })).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
});
