import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ForwardingAddressForm } from "./forwarding-address-form";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); refresh.mockReset(); });
const TENANCY = "20000000-0000-4000-8000-000000000001";

describe("resident forwarding address", () => {
  it("refuses a partial address before sending it", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<ForwardingAddressForm tenancyId={TENANCY} hasAddress={false} locale="es-MX" disabled={false} />);
    fireEvent.change(screen.getByLabelText("Dirección postal"), { target: { value: "Calle 1" } });
    fireEvent.click(screen.getByRole("button", { name: "Guardar dirección" }));
    expect(screen.getByRole("status")).toHaveTextContent("dirección postal completa");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("saves the address and refreshes the page", async () => {
    const fetchMock = vi.fn(async () => Response.json({ tenancyId: TENANCY, providedByKind: "resident", providedAt: "2027-02-01T10:00:00Z", firstProvidedAt: "2027-02-01T10:00:00Z", changed: true }));
    vi.stubGlobal("fetch", fetchMock);
    render(<ForwardingAddressForm tenancyId={TENANCY} hasAddress={false} locale="en-US" disabled={false} />);
    fireEvent.change(screen.getByLabelText("Mailing address"), { target: { value: "12 Harbor Street\nSpringfield, IL 62701" } });
    fireEvent.click(screen.getByRole("button", { name: "Save address" }));
    await waitFor(() => expect(screen.getByText("Saved. Your property team can see it now.")).toBeTruthy());
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(`/api/v1/tenancies/${TENANCY}/forwarding-address`);
    expect(JSON.parse(String(init.body))).toEqual({ address: "12 Harbor Street\nSpringfield, IL 62701" });
    expect(refresh).toHaveBeenCalled();
  });
});
