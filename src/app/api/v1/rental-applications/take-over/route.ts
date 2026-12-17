import { NextResponse } from "next/server";
import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { prepareRentalApplicationLeaseSchema } from "@/lib/validation/rental-application";

const reply = (body: unknown, status: number) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store" },
});
const receipt = z.object({ applicationId: z.uuid(), status: z.literal("lease_preparation"), applicationVersion: z.number().int(),
  unitId: z.uuid(), setupId: z.uuid(), setupRevision: z.number().int().positive() });

export async function POST(request: Request) {
  const parsed = prepareRentalApplicationLeaseSchema.safeParse(await request.json().catch(() => null));
  const operation = z.uuid().safeParse(request.headers.get("idempotency-key"));
  if (!parsed.success || !operation.success) return reply({ error: "Check the application and takeover request." }, 400);
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.organizationId !== parsed.data.organizationId) {
    return reply({ error: "The workspace changed. Open the application in its own workspace." }, 409);
  }
  const client = await createClient();
  const { data, error } = await client.rpc("take_over_professional_application_preparation", {
    p_organization_id: parsed.data.organizationId,
    p_application_id: parsed.data.applicationId,
    p_expected_version: parsed.data.expectedVersion,
    p_operation_id: operation.data,
  });
  if (error) {
    if (error.code === "42501") return reply({ error: "An authorized workspace owner can take over this preparation." }, 403);
    if (["40001", "23505", "23514"].includes(error.code)) {
      return reply({ error: "This draft changed or is already assigned for signing. Reload the application to review its current status." }, 409);
    }
  }
  const parsedReceipt = receipt.safeParse(data);
  if (error || !parsedReceipt.success || parsedReceipt.data.applicationId !== parsed.data.applicationId
    || parsedReceipt.data.applicationVersion <= parsed.data.expectedVersion) {
    return reply({ error: "The takeover could not be confirmed. Retry the same operation." }, 502);
  }
  return reply(data, 200);
}
