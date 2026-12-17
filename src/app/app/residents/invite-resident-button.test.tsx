import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InviteResidentButton } from "./invite-resident-button";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const props = {
  personId: "10000000-0000-4000-8000-000000000001", organizationId: "10000000-0000-4000-8000-000000000002",
  email: "resident@example.test", invitationState: "not_invited" as const, invitationDelivery: null, disabled: false,
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockClear(); });

it("queues the selected recipient language through the existing resident invitation", async () => {
  const send = vi.fn().mockResolvedValue(Response.json({ deliveryState: "queued" }, { status: 201 }));
  vi.stubGlobal("fetch", send);
  render(<InviteResidentButton {...props} />);

  const language = screen.getByRole("combobox", { name: "Invitation language" });
  expect(language).toHaveValue("en-US");
  expect(screen.getByRole("option", { name: "Español (México)" })).toHaveAttribute("lang", "es-MX");
  fireEvent.change(language, { target: { value: "es-MX" } });
  fireEvent.click(screen.getByRole("button", { name: "Invite to portal" }));

  expect(await screen.findByText("Invitation queued")).toBeVisible();
  const [path, request] = send.mock.calls[0];
  expect(path).toBe("/api/v1/invitations");
  expect(JSON.parse(request.body)).toEqual({ organizationId: props.organizationId, relationshipType: "resident_person",
    relationshipId: props.personId, email: props.email, locale: "es-MX", redirectSurface: "crecy_living" });
  expect(request.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(refresh).toHaveBeenCalledOnce();
});

it("locks the recipient language and retries the exact request after an unconfirmed response", async () => {
  const send = vi.fn().mockRejectedValueOnce(new Error("The connection was interrupted."))
    .mockResolvedValueOnce(Response.json({ deliveryState: "queued" }, { status: 201 }));
  vi.stubGlobal("fetch", send);
  render(<InviteResidentButton {...props} />);
  const language = screen.getByRole("combobox", { name: "Invitation language" });
  fireEvent.change(language, { target: { value: "es-MX" } });
  const invite = screen.getByRole("button", { name: "Invite to portal" });
  fireEvent.click(invite);

  expect(await screen.findByRole("alert")).toHaveTextContent("Retry to confirm the same invitation and language.");
  expect(language).toBeDisabled();
  expect(language).toHaveValue("es-MX");
  expect(invite).toBeEnabled();
  fireEvent.click(invite);
  expect(await screen.findByText("Invitation queued")).toBeVisible();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
});
