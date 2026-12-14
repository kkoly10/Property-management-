import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { PaymentConnectionItem } from "@/lib/data/payment-connections";
import { PaymentConnectionPanel } from "./payment-connection-panel";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const item: PaymentConnectionItem = {
  organizationId: "b1000000-0000-4000-8000-000000000001", operatingEntityId: "b1000000-0000-4000-8000-000000000002",
  providerConnectionId: "b1000000-0000-4000-8000-000000000003", providerAccountReference: "acct_••••test",
  entityDisplayName: "Fixture entity", countryCode: "US", status: "pending", updatedAt: null,
  chargesEnabled: false, payoutsEnabled: false, capabilities: {}, requirements: {
    currentlyDue: [], eventuallyDue: [], pastDue: [], pendingVerification: [], disabledReason: null,
  },
};

afterEach(() => vi.unstubAllGlobals());

it("waits for an explicit verified refresh and keeps the normal onboarding action available", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ providerConnectionId: item.providerConnectionId, status: "enabled" })));
  vi.stubGlobal("fetch", fetch);
  const { rerender } = render(<PaymentConnectionPanel items={[item]} authenticatorLevel="aal1" />);
  expect(screen.getByRole("link", { name: "Verify with MFA" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Refresh Stripe status" })).not.toBeInTheDocument();

  rerender(<PaymentConnectionPanel items={[item]} authenticatorLevel="aal2" />);
  expect(screen.getByRole("button", { name: "Continue verification" })).toBeVisible();
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Refresh Stripe status" }));
  expect(await screen.findByRole("status")).toHaveTextContent("Stripe status refreshed.");
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/v1/payment-connections/stripe/refresh", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ organizationId: item.organizationId, operatingEntityId: item.operatingEntityId }),
  });
  expect(refresh).toHaveBeenCalledOnce();
});
