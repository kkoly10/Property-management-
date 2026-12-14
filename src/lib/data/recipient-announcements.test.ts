import { beforeEach, expect, it, vi } from "vitest";
import { getRecipientAnnouncementDetail, getRecipientAnnouncementHistory, getRecipientAnnouncementPreview } from "./announcements";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const deliveryId = "70000000-0000-4000-8000-000000000001";
const recipientItem = {
  announcementId: "70000000-0000-4000-8000-000000000002", deliveryId,
  propertyId: null, propertyName: null, title: "Fixture announcement", locale: "es-MX",
  audienceType: "organization_residents", deliveryStatus: "delivered",
  publishedAt: "2026-12-12T12:00:00.123456+00:00", deliveredAt: "2026-12-12T12:00:00.123456+00:00",
};
const exact = { ...recipientItem, bodyText: "An exact fixture body" };
const page = { total: 53, items: [recipientItem], nextId: null, invalidCursor: false };

beforeEach(() => rpc.mockReset());

it.each([["resident_person", 3], ["owner_entity", 4]] as const)("reads the %s dashboard cards with the independent total", async (relationship, limit) => {
  rpc.mockResolvedValue({ data: { ...page, items: [exact] }, error: null });
  expect(await getRecipientAnnouncementPreview(relationship, limit)).toMatchObject({ mode: "ready", total: 53, items: [exact] });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_recipient_announcement_page", {
    p_relationship_type: relationship, p_after_delivery_id: null, p_limit: limit, p_include_body: true,
  });
});

it("uses the delivery cursor and only returns history metadata", async () => {
  rpc.mockResolvedValue({ data: { ...page, items: [exact] }, error: null });
  expect(await getRecipientAnnouncementHistory("resident_person", deliveryId)).toMatchObject({ mode: "ready", total: 53, items: [recipientItem] });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_recipient_announcement_page", {
    p_relationship_type: "resident_person", p_after_delivery_id: deliveryId, p_limit: 25, p_include_body: false,
  });
  rpc.mockResolvedValue({ data: { ...page, items: [], invalidCursor: true }, error: null });
  expect(await getRecipientAnnouncementHistory("resident_person", deliveryId)).toMatchObject({ invalidCursor: true, items: [] });
});

it("validates a direct delivery ID and returns an exact body or empty result", async () => {
  expect(await getRecipientAnnouncementDetail("owner_entity", "bad-id")).toEqual({ mode: "ready", item: null });
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce({ data: exact, error: null });
  expect(await getRecipientAnnouncementDetail("owner_entity", deliveryId)).toEqual({ mode: "ready", item: exact });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_recipient_announcement_detail", { p_relationship_type: "owner_entity", p_delivery_id: deliveryId });
  rpc.mockResolvedValueOnce({ data: null, error: null });
  expect(await getRecipientAnnouncementDetail("owner_entity", deliveryId)).toEqual({ mode: "ready", item: null });
  rpc.mockResolvedValueOnce({ data: { ...exact, deliveryId: "70000000-0000-4000-8000-000000000003" }, error: null });
  expect(await getRecipientAnnouncementDetail("owner_entity", deliveryId)).toMatchObject({ mode: "error", item: null });
});
