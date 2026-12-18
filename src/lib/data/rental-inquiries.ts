import "server-only";
import { getRentalQueue, type RentalQueueInput } from "@/lib/data/rental-queues";
import { isRentalInquiryTopic, type RentalInquiryTopic } from "@/lib/rental-inquiry-topics";

export type RentalInquiryItem = {
  id: string;
  publicReference: string;
  listingId: string;
  unitId: string;
  firstName: string;
  lastName: string;
  email: string;
  question: string;
  topic: RentalInquiryTopic | null;
  status: "open" | "closed";
  verifiedAt: string;
  createdAt: string;
  version: number;
};

export type RentalInquiryWorkspace = {
  mode: "setup" | "ready" | "error" | "unavailable" | "not_found";
  organizationId: string | null;
  unitId: string;
  unitName: string;
  /** The rental's own time zone, so "received" reads as the landlord's local time. */
  timeZone: string;
  items: RentalInquiryItem[];
  total: number; nextId: string | null;
};

const PREVIEW_UNIT = "80000000-0000-4000-8000-000000000008";

function previewItem(): RentalInquiryItem {
  return {
    id: "98000000-0000-4000-8000-000000000098",
    publicReference: "INQ-DEMO12345678",
    listingId: "99000000-0000-4000-8000-000000000099",
    unitId: PREVIEW_UNIT,
    firstName: "Jamie",
    lastName: "Renter",
    email: "jamie.renter@example.com",
    question: "Is the driveway parking space available every day, and is water included in the monthly rent?",
    topic: "parking",
    status: "open",
    verifiedAt: "2026-09-26T08:00:00Z",
    createdAt: "2026-09-26T07:55:00Z",
    version: 2,
  };
}

export async function getRentalInquiryWorkspace(
  unitId: string, input: RentalQueueInput = { view: "open", afterId: null, reference: null },
): Promise<RentalInquiryWorkspace> {
  const queue = await getRentalQueue(unitId, "rental_inquiries",
    "id,public_reference,listing_id,unit_id,first_name,last_name,email,question,topic,status,verified_at,created_at,version", input);
  const base = {
    mode: queue.mode, organizationId: queue.organizationId, unitId, unitName: queue.unitName,
    timeZone: queue.property?.time_zone || "UTC",
    total: queue.total, nextId: queue.nextId,
  };
  if (queue.mode === "setup") {
    const visible = unitId === PREVIEW_UNIT && input.view === "open"
      && (!input.reference || input.reference === previewItem().publicReference);
    return { ...base, unitName: "Sample basement apartment", items: visible ? [previewItem()] : [] };
  }
  return { ...base, items: queue.rows.map((row) => ({
    id: String(row.id),
    publicReference: String(row.public_reference),
    listingId: String(row.listing_id),
    unitId: String(row.unit_id),
    firstName: String(row.first_name),
    lastName: String(row.last_name),
    email: String(row.email),
    question: String(row.question),
    topic: isRentalInquiryTopic(row.topic) ? row.topic : null,
    status: row.status === "closed" ? "closed" : "open",
    verifiedAt: String(row.verified_at),
    createdAt: String(row.created_at),
    version: Number(row.version),
  })),
  };
}
