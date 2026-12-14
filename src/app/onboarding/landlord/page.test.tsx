import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import LandlordEntryPage from "./page";

const mocks = vi.hoisted(() => ({ context: vi.fn(), pricingIntent: vi.fn(), selectRental: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/organization/setup", () => ({ getSignupPricingIntent: mocks.pricingIntent }));
vi.mock("./actions", () => ({ selectRentalWorkspaceAction: mocks.selectRental }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(path); } }));

afterEach(() => { cleanup(); vi.resetAllMocks(); });

it.each([
  { lang: "es-MX", destination: "/app/rentals?lang=es-MX" },
  { lang: undefined, destination: "/app/rentals" },
  { lang: ["es-MX", "es-MX"], destination: "/app/rentals" },
])("carries only the normalized presentation language to the selected rental workspace ($lang)", async ({ lang, destination }) => {
  mocks.context.mockResolvedValue({ state: "active", active: { customerPath: "self_managing" } });
  mocks.pricingIntent.mockResolvedValue({ id: "30000000-0000-4000-8000-000000000003", customerPath: "self_managing" });

  await expect(LandlordEntryPage({ searchParams: Promise.resolve({ lang, path: "property_manager", intent: "30000000-0000-4000-8000-000000000003" }) }))
    .rejects.toMatchObject({ message: destination });
});

it("focuses the rejected Spanish choice and offers a full reload with only the verified landlord intent and locale", async () => {
  const rental = { organizationId: "30000000-0000-4000-8000-000000000001", displayName: "Maple Rental", customerPath: "self_managing" };
  const other = { organizationId: "30000000-0000-4000-8000-000000000002", displayName: "Another Rental", customerPath: "self_managing" };
  const professional = { organizationId: "30000000-0000-4000-8000-000000000003", displayName: "Professional Workspace", customerPath: "property_manager" };
  const intent = "30000000-0000-4000-8000-000000000004";
  const message = "El espacio de trabajo de rentas seleccionado no está disponible.";
  mocks.context.mockResolvedValue({ state: "unselected", organizations: [rental, other, professional], active: null });
  mocks.pricingIntent.mockResolvedValue({ id: intent, customerPath: "self_managing" });
  mocks.selectRental.mockResolvedValue({ status: "error", message });

  render(await LandlordEntryPage({ searchParams: Promise.resolve({ lang: "es-MX", intent, unrelated: professional.organizationId }) }));
  const choice = screen.getByRole("button", { name: /Maple Rental/ });
  expect(choice).toHaveAttribute("name", "organizationId");
  expect(choice).toHaveAttribute("value", rental.organizationId);
  expect(screen.queryByRole("button", { name: /Professional Workspace/ })).not.toBeInTheDocument();
  fireEvent.click(choice);
  const alert = await screen.findByRole("alert");
  await waitFor(() => expect(alert).toHaveFocus());
  expect(alert).toHaveTextContent(message);
  expect(screen.getByRole("link", { name: "Vuelve a cargar tus espacios de rentas" }))
    .toHaveAttribute("href", `/onboarding/landlord?intent=${intent}&lang=es-MX`);
  expect(screen.getByRole("button", { name: /Another Rental/ })).toBeEnabled();
  expect(mocks.selectRental).toHaveBeenCalledTimes(1);
  expect(Object.fromEntries(mocks.selectRental.mock.calls[0][1])).toEqual({ organizationId: rental.organizationId, lang: "es-MX" });
});
