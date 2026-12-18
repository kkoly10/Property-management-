import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { StaffInviteForm } from "./staff-invite-form";

const refresh = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockClear(); });

it("submits the selected invitation language with the unchanged role, property and MFA and shows the queued receipt", async () => {
  const organizationId = "10000000-0000-4000-8000-000000000001";
  const propertyId = "10000000-0000-4000-8000-000000000002";
  const recipient = "staff@example.invalid";
  const send = vi.fn().mockResolvedValue(Response.json({ deliveryState: "queued",
    activationUrl: "https://app.crecyos.com/settings/team/accept?token=synthetic&lang=es-MX" }, { status: 201 }));
  vi.stubGlobal("fetch", send);

  render(<StaffInviteForm organizationId={organizationId} authenticatorLevel="aal2" disabled={false}
    roles={[{ code: "accountant", displayName: "Accountant", organizationWideAllowed: true, sensitive: true }]}
    properties={[{ propertyId, propertyName: "Scope fixture" }]} />);
  const language = screen.getByRole("combobox", { name: "Invitation language" });
  expect(language).toHaveValue("en-US");
  expect(screen.getByRole("option", { name: "Español (México)" })).toHaveAttribute("lang", "es-MX");
  const email = screen.getByRole("textbox", { name: "Email" });
  fireEvent.change(email, { target: { value: recipient } });
  fireEvent.change(language, { target: { value: "es-MX" } });
  fireEvent.change(screen.getByRole("textbox", { name: /Audit reason/ }), { target: { value: "Finance support fixture" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Scope fixture" }));
  const mfa = screen.getByRole("checkbox", { name: "Require MFA for this user" });
  expect(mfa).toBeChecked();
  expect(mfa).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Invite staff member" }));

  expect(await screen.findByRole("button", { name: "Copy activation link" })).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent("its email is queued for delivery");
  expect(email).toHaveValue("");
  expect(language).toHaveValue("en-US");
  expect(refresh).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  const [path, request] = send.mock.calls[0];
  expect(path).toBe("/api/v1/staff/invitations");
  expect(JSON.parse(request.body)).toEqual({ organizationId, email: recipient, roleCode: "accountant", propertyIds: [propertyId],
    mfaRequired: true, locale: "es-MX", auditReason: "Finance support fixture", startsAt: null, endsAt: null });
});

it("lets each role start from its own two-factor default and says what the role is for", () => {
  render(<StaffInviteForm organizationId="10000000-0000-4000-8000-000000000001" authenticatorLevel="aal2" disabled={false}
    roles={[{ code: "accountant", displayName: "Accountant", organizationWideAllowed: true, sensitive: true },
      { code: "maintenance_technician", displayName: "Maintenance technician", organizationWideAllowed: false, sensitive: false }]}
    properties={[]} />);
  const mfa = screen.getByRole("checkbox", { name: "Require MFA for this user" });
  expect(mfa).toBeChecked();
  fireEvent.change(screen.getByRole("combobox", { name: "Role" }), { target: { value: "maintenance_technician" } });
  // The accountant's forced box does not carry over to a technician; it can still be ticked by choice.
  expect(mfa).not.toBeChecked();
  expect(mfa).toBeEnabled();
  expect(screen.getByText(/Does the repairs assigned to them/)).toBeVisible();
});
