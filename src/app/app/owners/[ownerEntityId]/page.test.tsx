import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import OperatorOwnerDetailPage from "./page";

const { detail, activeOrganization } = vi.hoisted(() => ({ detail: vi.fn(), activeOrganization: vi.fn() }));
vi.mock("@/lib/data/owners", () => ({ getOperatorOwnerDetail: detail }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }), notFound: vi.fn() }));

it("shows adjacent dated interests separately without claiming a property-wide allocation", async () => {
  const organizationId = "a0000000-0000-4000-8000-000000000001";
  const ownerEntityId = "a0000000-0000-4000-8000-000000000002";
  const property = { propertyId: "a0000000-0000-4000-8000-000000000003", propertyName: "Maple Court" };
  activeOrganization.mockResolvedValue(organizationId);
  detail.mockResolvedValue({
    mode: "ready",
    owner: { ownerEntityId, displayName: "Maple Owners", entityType: "company", email: null, phoneE164: null, status: "active", propertyCount: 1 },
    properties: [property],
    interests: [
      { ...property, ownershipInterestId: "later", ownershipFraction: 0.60876543, effectiveFrom: "2026-07-01", effectiveTo: null },
      { ...property, ownershipInterestId: "earlier", ownershipFraction: 0.60123456, effectiveFrom: "2026-01-01", effectiveTo: "2026-06-30" },
    ],
  });

  render(await OperatorOwnerDetailPage({ params: Promise.resolve({ ownerEntityId }) }));

  expect(detail).toHaveBeenCalledWith(organizationId, ownerEntityId);
  const [later, earlier] = screen.getAllByRole("listitem");
  expect(within(later).getByText("2026-07-01 → ongoing")).toBeVisible();
  expect(within(later).getByText("60.876543%")).toBeVisible();
  expect(within(earlier).getByText("2026-01-01 → 2026-06-30")).toBeVisible();
  expect(within(earlier).getByText("60.123456%")).toBeVisible();
  expect(screen.queryByText(/already allocated|121%/)).not.toBeInTheDocument();
  expect(screen.getByText("Statements require 100% combined ownership on each date with posted income or expenses.")).toBeVisible();
});
