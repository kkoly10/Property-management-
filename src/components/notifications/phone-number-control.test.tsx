import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PhoneNumberControl } from "./phone-number-control";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockReset(); });

const status = (overrides: Record<string, unknown> = {}) =>
  Response.json({ configured: true, phoneLast4: null, verified: false, optedOut: false, pendingLast4: null, ...overrides });

it("offers nothing on a deployment that cannot send texts", async () => {
  const request = vi.fn().mockResolvedValue(status({ configured: false }));
  vi.stubGlobal("fetch", request);
  const { container } = render(<PhoneNumberControl />);
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(container).toBeEmptyDOMElement();
});

it("sends a code only with a valid number and the consent box checked, then confirms it", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(status())
    .mockResolvedValueOnce(Response.json({ pendingLast4: "0142" }, { status: 202 }))
    .mockResolvedValueOnce(Response.json({ code: "VERIFICATION_CODE_WRONG", error: "x", attemptsLeft: 4 }, { status: 422 }))
    .mockResolvedValueOnce(Response.json({ verified: true, phoneLast4: "0142" }));
  vi.stubGlobal("fetch", request);
  render(<PhoneNumberControl />);

  fireEvent.change(await screen.findByLabelText("Mobile number"), { target: { value: "020 7946 0018" } });
  fireEvent.click(screen.getByRole("button", { name: "Text me a code" }));
  expect(await screen.findByText("Enter a US, Canadian or Mexican mobile number.")).toBeVisible();

  fireEvent.change(screen.getByLabelText("Mobile number"), { target: { value: "(512) 555-0142" } });
  fireEvent.click(screen.getByRole("button", { name: "Text me a code" }));
  expect(await screen.findByText("Agree to receive text messages to continue.")).toBeVisible();
  expect(request).toHaveBeenCalledOnce();

  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Text me a code" }));
  expect(await screen.findByText(/texted to the number ending in 0142/)).toBeVisible();
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ phone: "+15125550142", consent: true, locale: "en-US" });

  fireEvent.change(screen.getByLabelText("Code"), { target: { value: "999999" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findByText("That code is not right. 4 tries left.")).toBeVisible();
  const wrongKey = request.mock.calls[2][1].headers["Idempotency-Key"];

  fireEvent.change(screen.getByLabelText("Code"), { target: { value: "111111" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  expect(await screen.findByText(/Texts go to the number ending in 0142/)).toBeVisible();
  expect(request.mock.calls[3][1].headers["Idempotency-Key"]).not.toBe(wrongKey);
  expect(refresh).toHaveBeenCalledOnce();
});

it("tells someone who replied STOP how texts resume, and lets them remove the number", async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(status({ verified: true, phoneLast4: "0142", optedOut: true }))
    .mockResolvedValueOnce(Response.json({ removed: true }));
  vi.stubGlobal("fetch", request);
  render(<PhoneNumberControl locale="es-MX" />);
  expect(await screen.findByText(/Respondiste STOP/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Quitar número" }));
  expect(await screen.findByLabelText("Número de celular")).toBeVisible();
  expect(request.mock.calls[1][1]).toEqual({ method: "DELETE" });
});
