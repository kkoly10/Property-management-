import { beforeEach, expect, it, vi } from "vitest";
import { parsePaymentSetupScope, paymentSetupHref } from "@/lib/organization/payment-setup";

const { from, select, eq, maybeSingle, getWorkspace, configured } = vi.hoisted(() => ({
  from: vi.fn(), select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn(), getWorkspace: vi.fn(), configured: vi.fn(),
}));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => true }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ from }) }));
vi.mock("@/lib/data/payment-connections", () => ({ getPaymentConnectionWorkspace: getWorkspace }));
vi.mock("@/lib/stripe/connect", () => ({ hasStripeConnectConfiguration: configured }));

import { getProfessionalPaymentSetup } from "./payment-setup";

const organizationId = "ab000000-0000-4000-8000-000000000010";
const bookId = "ab000000-0000-4000-8000-000000000011";
const entityId = "ab000000-0000-4000-8000-000000000012";
const siblingEntity = "ab000000-0000-4000-8000-000000000013";
const book = { id: bookId, organization_id: organizationId, operating_entity_id: entityId };
const connection = { organizationId, operatingEntityId: entityId, entityDisplayName: "Ontario Property Group",
  status: "not_connected", chargesEnabled: false, payoutsEnabled: false };

beforeEach(() => {
  vi.resetAllMocks();
  from.mockReturnValue({ select });
  select.mockReturnValue({ eq });
  eq.mockReturnValue({ eq, maybeSingle });
  maybeSingle.mockResolvedValue({ data: book, error: null });
  getWorkspace.mockResolvedValue({ mode: "ready", items: [connection] });
  configured.mockReturnValue(false);
});

it("reads the exact open book and connection even when a sibling entity sorts first", async () => {
  getWorkspace.mockResolvedValueOnce({ mode: "ready", items: [{ ...connection, operatingEntityId: siblingEntity }, connection] });
  expect(await getProfessionalPaymentSetup(organizationId, bookId)).toEqual({ mode: "ready", target: {
    organizationId, operatingEntityId: entityId, entityDisplayName: connection.entityDisplayName,
    status: "not_connected", stripeConfigured: false,
  } });
  expect(from).toHaveBeenCalledExactlyOnceWith("accounting_books");
  expect(eq.mock.calls).toEqual([["organization_id", organizationId], ["id", bookId], ["status", "open"]]);
  expect(getWorkspace).toHaveBeenCalledExactlyOnceWith(organizationId);
});

it("hides a ready account and distinguishes an incomplete, restricted or unavailable setup", async () => {
  getWorkspace.mockResolvedValueOnce({ mode: "ready", items: [{ ...connection, status: "enabled", chargesEnabled: true, payoutsEnabled: true }] })
    .mockResolvedValueOnce({ mode: "ready", items: [{ ...connection, status: "enabled", chargesEnabled: true }] })
    .mockResolvedValueOnce({ mode: "ready", items: [{ ...connection, status: "restricted" }] })
    .mockResolvedValueOnce({ mode: "error", items: [] });
  expect(await getProfessionalPaymentSetup(organizationId, bookId)).toEqual({ mode: "none" });
  expect(await getProfessionalPaymentSetup(organizationId, bookId)).toMatchObject({ mode: "ready", target: { status: "review" } });
  expect(await getProfessionalPaymentSetup(organizationId, bookId)).toMatchObject({ mode: "ready", target: { status: "restricted" } });
  expect(await getProfessionalPaymentSetup(organizationId, bookId)).toEqual({ mode: "unavailable" });
});

it("rejects a mismatched book and does not substitute an unauthorized entity", async () => {
  maybeSingle.mockResolvedValueOnce({ data: { ...book, id: siblingEntity }, error: null });
  expect(await getProfessionalPaymentSetup(organizationId, bookId)).toEqual({ mode: "unavailable" });
  expect(getWorkspace).not.toHaveBeenCalled();
  getWorkspace.mockResolvedValueOnce({ mode: "ready", items: [{ ...connection, operatingEntityId: siblingEntity }] });
  expect(await getProfessionalPaymentSetup(organizationId, bookId)).toEqual({ mode: "none" });
});

it("keeps the exact entity and presentation language through the hosted return query", () => {
  const url = new URL(paymentSetupHref({ organizationId, operatingEntityId: entityId }, "es-MX", "return"), "https://app.crecyos.com");
  expect(Object.fromEntries(url.searchParams)).toEqual({ workspace: organizationId, entity: entityId, lang: "es-MX", stripe: "return" });
  expect(parsePaymentSetupScope(Object.fromEntries(url.searchParams))).toEqual({ mode: "exact", organizationId, operatingEntityId: entityId });
  expect(parsePaymentSetupScope({ workspace: organizationId, entity: [entityId, siblingEntity] })).toEqual({ mode: "invalid" });
  expect(parsePaymentSetupScope({ workspace: organizationId })).toEqual({ mode: "invalid" });
});
