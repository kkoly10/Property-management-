import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { InviteResidentButton } from "@/app/app/residents/invite-resident-button";
import { EditResidentContact } from "./edit-resident-contact";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const organizationId = "10000000-0000-4000-8000-000000000002";
const personId = "10000000-0000-4000-8000-000000000001";
const contact = { personId, firstName: "Ana", lastName: "Diaz", email: null, phoneE164: null, version: 4, portalAccess: "none", canEdit: true };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockClear(); });

it("turns the invitation dead end into an email editor that saves against the loaded version", async () => {
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json(contact))
    .mockResolvedValueOnce(Response.json({ ...contact, email: "ana@example.com", version: 5 }));
  vi.stubGlobal("fetch", send);
  render(<InviteResidentButton personId={personId} organizationId={organizationId} email={null} invitationState="not_invited"
    invitationDelivery={null} disabled={false} />);

  fireEvent.click(screen.getByRole("button", { name: "Add an email to invite" }));
  const email = await screen.findByLabelText("Email");
  expect(send.mock.calls[0][0]).toBe(`/api/v1/residents/${personId}?organizationId=${organizationId}`);
  fireEvent.change(email, { target: { value: "ana@example.com" } });
  fireEvent.click(screen.getByRole("button", { name: "Save contact" }));

  expect(await screen.findByText("Contact details saved.")).toBeVisible();
  const [path, request] = send.mock.calls[1];
  expect(path).toBe(`/api/v1/residents/${personId}`);
  expect(request.method).toBe("PATCH");
  expect(request.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
  expect(JSON.parse(request.body)).toEqual({ firstName: "Ana", lastName: "Diaz", email: "ana@example.com", phone: "", organizationId, expectedVersion: 4 });
  expect(refresh).toHaveBeenCalledOnce();
});

it("locks the email of a resident with active portal access", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ ...contact, email: "ana@example.com", portalAccess: "active" })));
  render(<EditResidentContact organizationId={organizationId} personId={personId} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit contact" }));
  expect(await screen.findByLabelText("Email")).toBeDisabled();
  expect(screen.getByText(/signs in to the portal with this email/)).toBeVisible();
  expect(screen.getByLabelText("Phone")).toBeEnabled();
});

it("retries an unconfirmed save with the same key and offers a reload after a version conflict", async () => {
  const send = vi.fn()
    .mockResolvedValueOnce(Response.json(contact))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ error: "These contact details changed in another session.", code: "VERSION_CONFLICT" }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ...contact, lastName: "Changed elsewhere", version: 6 }));
  vi.stubGlobal("fetch", send);
  render(<EditResidentContact organizationId={organizationId} personId={personId} />);
  fireEvent.click(screen.getByRole("button", { name: "Edit contact" }));
  fireEvent.change(await screen.findByLabelText("Last name"), { target: { value: "Díaz" } });
  const save = screen.getByRole("button", { name: "Save contact" });
  fireEvent.click(save);
  expect(await screen.findByText(/connection dropped/)).toBeVisible();
  fireEvent.click(save);
  expect(await screen.findByText(/changed in another session/)).toBeVisible();
  expect(send.mock.calls[2][1].headers["idempotency-key"]).toBe(send.mock.calls[1][1].headers["idempotency-key"]);

  fireEvent.click(screen.getByRole("button", { name: "Reload details" }));
  expect(await screen.findByDisplayValue("Changed elsewhere")).toBeVisible();
});
