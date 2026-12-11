import { expect, it, vi } from "vitest";
import LandlordEntryPage from "./page";

const mocks = vi.hoisted(() => ({ context: vi.fn(), pricingIntent: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/organization/setup", () => ({ getSignupPricingIntent: mocks.pricingIntent }));
vi.mock("@/lib/organization/actions", () => ({ selectOrganization: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (path: string) => { throw new Error(path); } }));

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
