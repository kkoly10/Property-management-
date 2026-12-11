import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RentalWorkspace } from "@/lib/data/homeowner-rentals";
import { getRentalWorkspace } from "@/lib/data/homeowner-rentals";
import { getInventorySetupDraft } from "@/lib/organization/setup";
import RentalSetupPage from "./page";

vi.mock("@/lib/data/homeowner-rentals", () => ({ getRentalWorkspace: vi.fn() }));
vi.mock("@/lib/organization/setup", () => ({ getInventorySetupDraft: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({}) }));
vi.mock("./draft-action", () => ({ saveRentalSetupDraft: vi.fn() }));

const organizationId = "b1000000-0000-4000-8000-000000000001";
const workspace: RentalWorkspace = {
  mode: "ready", actorId: "test-operator",
  organization: { organizationId, displayName: "Rental workspace", slug: "test-rentals", roleCode: "org_owner", customerPath: "self_managing" },
  properties: [], books: [], units: [], tenancies: [],
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getRentalWorkspace).mockResolvedValue(workspace);
});
afterEach(cleanup);

describe("private rental setup loads the scoped draft", () => {
  it.each([
    ["en-US", "Setup information is unavailable. Refresh before continuing.", "Review rental setup"],
    ["es-MX", "La información de configuración no está disponible. Vuelve a cargar la página antes de continuar.", "Revisa la configuración de la renta"],
  ])("shows retry guidance in %s when the workspace loads but its draft does not", async (lang, message, reviewLabel) => {
    vi.mocked(getInventorySetupDraft).mockResolvedValue(null);

    render(await RentalSetupPage({ searchParams: Promise.resolve({ lang }) }));

    expect(getInventorySetupDraft).toHaveBeenCalledExactlyOnceWith(organizationId, "rental");
    expect(screen.getByRole("alert")).toHaveTextContent(message);
    expect(screen.queryByRole("button", { name: reviewLabel })).not.toBeInTheDocument();
  });

  it("shows the setup controls for a valid empty draft at revision zero", async () => {
    vi.mocked(getInventorySetupDraft).mockResolvedValue({ revision: 0, fields: {}, operationKey: null });

    render(await RentalSetupPage({ searchParams: Promise.resolve({}) }));

    expect(getInventorySetupDraft).toHaveBeenCalledExactlyOnceWith(organizationId, "rental");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Review rental setup" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Save rental draft" })).toBeEnabled();
    expect(screen.getByRole("link", { name: "Back to my rentals" })).toHaveAttribute("href", "/app/rentals");
  });

  it("keeps Mexican Spanish on the return to the existing rental workspace", async () => {
    vi.mocked(getInventorySetupDraft).mockResolvedValue({ revision: 0, fields: {}, operationKey: null });

    render(await RentalSetupPage({ searchParams: Promise.resolve({ lang: "es-MX" }) }));

    expect(screen.getByRole("link", { name: "Volver a mis rentas" })).toHaveAttribute("href", "/app/rentals?lang=es-MX");
  });

  it("continues to show an inactive preview without reading a draft", async () => {
    vi.mocked(getRentalWorkspace).mockResolvedValue({ ...workspace, mode: "setup", organization: null, actorId: null });

    render(await RentalSetupPage({ searchParams: Promise.resolve({}) }));

    expect(getInventorySetupDraft).not.toHaveBeenCalled();
    expect(screen.getByText("Setup preview. Saving requires a signed-in self-managing workspace.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Review rental setup" })).toBeDisabled();
  });
});
