import "server-only";
import { getRentalQueue, type RentalQueueInput } from "@/lib/data/rental-queues";
import { createClient } from "@/lib/supabase/server";
import { z } from "zod";

export type RentalApplicationItem = {
  id: string; publicReference: string;
  firstName: string; lastName: string; email: string;
  desiredMoveInOn: string; leaseTermText: string; applicantNote: string;
  listingTitle: string; rentAmountMinor: number; currencyCode: string;
  status: "submitted" | "lease_preparation" | "withdrawn" | "closed" | "converted";
  createdAt: string; version: number;
};
export type RentalApplicationWorkspace = {
  mode: "setup" | "ready" | "error" | "unavailable" | "not_found";
  organizationId: string | null; unitId: string; unitName: string;
  items: RentalApplicationItem[];
  professional?: boolean; canPrepareApplication?: boolean;
  total: number; nextId: string | null;
};

export async function getRentalApplicationWorkspace(
  unitId: string, input: RentalQueueInput = { view: "open", afterId: null, reference: null },
): Promise<RentalApplicationWorkspace> {
  const queue = await getRentalQueue(unitId, "rental_applications",
    "id,public_reference,first_name,last_name,email,desired_move_in_on,lease_term_text,applicant_note,listing_title_snapshot,listing_rent_amount_minor,currency_code,status,created_at,version", input);
  const base = {
    mode: queue.mode, organizationId: queue.organizationId, unitId, unitName: queue.unitName,
    total: queue.total, nextId: queue.nextId,
    professional: "professional" in queue ? queue.professional : undefined,
    canPrepareApplication: "canPrepareApplication" in queue ? queue.canPrepareApplication : undefined,
  };
  return { ...base, items: queue.rows.map((row) => ({
    id: String(row.id), publicReference: String(row.public_reference),
    firstName: String(row.first_name), lastName: String(row.last_name), email: String(row.email),
    desiredMoveInOn: String(row.desired_move_in_on), leaseTermText: String(row.lease_term_text),
    applicantNote: String(row.applicant_note),
    listingTitle: String(row.listing_title_snapshot),
    rentAmountMinor: Number(row.listing_rent_amount_minor),
    currencyCode: String(row.currency_code),
    status: (row.status === "lease_preparation" || row.status === "withdrawn"
      || row.status === "closed" || row.status === "converted")
      ? row.status : "submitted",
    createdAt: String(row.created_at), version: Number(row.version),
  })),
  };
}

const preparationAccess = z.array(z.object({ applicationId: z.uuid(), canContinue: z.boolean(), canIssue: z.boolean(), canTakeOver: z.boolean() }));

export async function getProfessionalApplicationPreparationAccess(organizationId: string, unitId: string, applicationIds: string[]) {
  if (!applicationIds.length) return new Map<string, z.infer<typeof preparationAccess>[number]>();
  const client = await createClient();
  const { data, error } = await client.rpc("get_professional_application_preparation_access", {
    p_organization_id: organizationId, p_unit_id: unitId, p_application_ids: applicationIds,
  });
  const parsed = preparationAccess.safeParse(data);
  return !error && parsed.success ? new Map(parsed.data.map((row) => [row.applicationId, row])) : null;
}
