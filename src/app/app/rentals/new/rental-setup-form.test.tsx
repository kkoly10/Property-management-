import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RentalSetupForm } from "./rental-setup-form";
import { rentalFixture } from "@/lib/validation/homeowner-rental.fixture";
import type { RentalWorkspace } from "@/lib/data/homeowner-rentals";
const { replace, refresh } = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, refresh }) }));
vi.mock("./draft-action", () => ({ saveRentalSetupDraft: vi.fn() }));
const key = "b1000000-0000-4000-8000-000000000001";
const workspace: RentalWorkspace = { mode: "ready", actorId: "actor-a",
  organization: { organizationId: rentalFixture.organizationId, displayName: "Home rental", slug: "home", roleCode: "org_owner", customerPath: "self_managing", defaultTimeZone: "America/New_York", headquartersCountryCode: "US" },
  properties: [], books: [], units: [], tenancies: [],
};
const storageKey = `crecy:rental-setup:actor-a:${rentalFixture.organizationId}`;
beforeEach(() => { sessionStorage.clear(); vi.clearAllMocks(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function fillNew() {
  for (const [label, value] of [["Street address", "123 Example Street"], ["City", "Example City"], ["State or province", "VA"], ["Postal code", "22000"], ["Your full legal name or business name", "Example Homeowner"], ["Rental name, such as Basement apartment", "Basement"]]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  for (const name of ["entrance", "kitchen", "bathroom", "laundry"]) fireEvent.change(screen.getByLabelText(`${name} access`), { target: { value: "private" } });
}
describe("guided homeowner setup", () => {
  it("reviews the actual form and submits a validated rental before navigating", async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ unitId: key }) });
    vi.stubGlobal("fetch", fetcher);
    render(<RentalSetupForm workspace={workspace} />);
    fillNew();
    fireEvent.click(screen.getByRole("button", { name: "Review rental setup" }));
    expect(screen.getByRole("heading", { name: "Review before creating" })).toBeInTheDocument();
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Create my rental" }));
    await waitFor(() => expect(replace).toHaveBeenCalledWith(`/app/rentals/${key}`));
    const body = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(body.organizationId).toBe(rentalFixture.organizationId);
    expect(body.space.name).toBe("Basement");
    expect(body.property.timeZone).toBe("America/New_York");
    expect(sessionStorage.getItem(storageKey)).toBeNull();
  });
  it("reuses the exact payload and operation key after an unconfirmed response and remount", async () => {
    sessionStorage.setItem(storageKey, JSON.stringify({ key, payload: rentalFixture }));
    const fetcher = vi.fn().mockResolvedValueOnce({ ok: false, status: 502, json: async () => ({ error: "Unconfirmed result" }) })
      .mockResolvedValueOnce({ ok: true, status: 201, json: async () => ({ unitId: key }) });
    vi.stubGlobal("fetch", fetcher);
    const first = render(<RentalSetupForm workspace={workspace} />);
    fireEvent.click(screen.getByRole("button", { name: "Resume pending setup" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry the same request" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Unconfirmed result"));
    expect(screen.getByRole("button", { name: "Edit details" })).toBeDisabled();
    first.unmount();
    render(<RentalSetupForm workspace={workspace} />);
    fireEvent.click(screen.getByRole("button", { name: "Resume pending setup" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry the same request" }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(fetcher.mock.calls[0][1]).toEqual(fetcher.mock.calls[1][1]);
    expect(fetcher.mock.calls[1][1].headers["idempotency-key"]).toBe(key);
  });
  it("does not resume another actor's saved request", () => {
    sessionStorage.setItem(storageKey, JSON.stringify({ key, payload: rentalFixture }));
    render(<RentalSetupForm workspace={{ ...workspace, actorId: "actor-b" }} />);
    // Another actor's saved attempt is not theirs to resume, so the option is not even offered.
    expect(screen.queryByRole("button", { name: "Resume pending setup" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Review before creating" })).not.toBeInTheDocument();
  });
  it("lets a known validation or plan rejection be edited without inventing a successful result", async () => {
    sessionStorage.setItem(storageKey, JSON.stringify({ key, payload: rentalFixture }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 422, json: async () => ({ error: "Plan limit" }) }));
    render(<RentalSetupForm workspace={workspace} />);
    fireEvent.click(screen.getByRole("button", { name: "Resume pending setup" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry the same request" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit details" })).toBeEnabled());
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });

  it("labels and associates a Spanish field error without changing Canadian geography defaults", () => {
    render(<RentalSetupForm locale="es-MX" workspace={{ ...workspace, organization: {
      ...workspace.organization!, headquartersCountryCode: "CA", defaultTimeZone: "America/Toronto",
    } }} />);
    expect(screen.getByLabelText("País")).toHaveValue("CA");
    expect(screen.getByLabelText("Zona horaria de la propiedad")).toHaveValue("America/Toronto");
    fireEvent.click(screen.getByRole("button", { name: "Revisa la configuración de la renta" }));
    expect(screen.getByRole("alert")).toHaveFocus();
    expect(screen.getByLabelText("Calle y número")).toHaveAccessibleDescription("Revisa el campo «Calle y número».");
    expect(screen.getByLabelText("Calle y número")).toHaveAttribute("aria-invalid", "true");
  });

  it.each([
    ["existing_renter", "Abre la configuración para agregar al inquilino que ya tienes.", "/setup?lang=es-MX"],
    ["find_renter", "Abre el editor para preparar el anuncio.", "/listing?lang=es-MX"],
    ["later", "Abre el registro privado de la renta.", "?lang=es-MX"],
    [undefined, "Abre el registro privado de la renta.", "?lang=es-MX"],
  ] as const)("shows the actual Spanish next step for %s and keeps the same replay key", async (firstAction, nextLabel, route) => {
    const attempt = { key, payload: rentalFixture, firstAction, draftRevision: 3 };
    sessionStorage.setItem(storageKey, JSON.stringify(attempt));
    const fetcher = vi.fn().mockResolvedValue({ ok: true, status: 201, json: async () => ({ unitId: key }) });
    vi.stubGlobal("fetch", fetcher);
    render(<RentalSetupForm workspace={workspace} locale="es-MX" />);
    fireEvent.click(screen.getByRole("button", { name: "Retoma la configuración pendiente" }));
    expect(screen.getByText(nextLabel)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Falta confirmar el resultado de un envío anterior.");
    expect(screen.getByRole("link", { name: "Consulta mis rentas" })).toHaveAttribute("href", "/app/rentals?lang=es-MX");
    fireEvent.click(screen.getByRole("button", { name: "Reintenta la misma solicitud" }));
    await waitFor(() => expect(replace).toHaveBeenCalledExactlyOnceWith(`/app/rentals/${key}${route}`));
    const request = fetcher.mock.calls[0][1];
    expect(JSON.parse(request.body)).toEqual(rentalFixture);
    expect(request.headers["idempotency-key"]).toBe(key);
    expect(request.headers["x-crecy-setup-revision"]).toBe("3");
    expect(request.headers["x-crecy-first-action"]).toBe(firstAction);
  });

  it("localizes a terminal rejection while retaining the existing unlock behavior", async () => {
    sessionStorage.setItem(storageKey, JSON.stringify({ key, payload: rentalFixture }));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 422,
      json: async () => ({ error: "Your plan cannot add another active rental. No setup records were created." }),
    }));
    render(<RentalSetupForm workspace={workspace} locale="es-MX" />);
    fireEvent.click(screen.getByRole("button", { name: "Retoma la configuración pendiente" }));
    fireEvent.click(screen.getByRole("button", { name: "Reintenta la misma solicitud" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("Tu plan llegó al límite de rentas activas."));
    expect(screen.getByRole("button", { name: "Edita los datos" })).toBeEnabled();
    expect(sessionStorage.getItem(storageKey)).toBeNull();
    expect(replace).not.toHaveBeenCalled();
  });
});
