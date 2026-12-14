"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { normalizeInspectionResponseComment, readInspectionResponseReceipt } from "@/lib/tenancies/condition-inspection";
import { inspectionResponseReasons, type InspectionResponseReason } from "./inspection-copy";

const reply = z.object({
  deliveryId: z.uuid(),
  expectedActorId: z.uuid(),
  decision: z.enum(["acknowledged", "disagreed"]),
  comment: z.string().transform(normalizeInspectionResponseComment).pipe(z.string().max(1000)),
  operationId: z.uuid(),
});

export type InspectionResponseResult =
  | { status: "success"; receipt: NonNullable<ReturnType<typeof readInspectionResponseReceipt>> }
  | { status: "error" | "blocked"; reason: InspectionResponseReason; message: string }
  | { status: "uncertain" };

function refused(status: "error" | "blocked", reason: InspectionResponseReason): InspectionResponseResult {
  return { status, reason, message: inspectionResponseReasons["en-US"][reason] };
}

export async function respondToInspection(form: FormData): Promise<InspectionResponseResult> {
  const parsed = reply.safeParse(Object.fromEntries(form));
  if (!parsed.success || (parsed.data.decision === "disagreed" && !parsed.data.comment)) {
    return refused("error", "invalidResponse");
  }
  const input = parsed.data;

  try {
    const client = await createClient();
    const { data: auth, error: authError } = await client.auth.getUser();
    if (authError || auth.user?.id !== input.expectedActorId) {
      return refused("blocked", "accountChanged");
    }

    const { error } = await client.rpc("respond_to_condition_inspection", {
      p_delivery_id: input.deliveryId, p_decision: input.decision, p_comment: input.comment, p_operation_id: input.operationId,
    });
    if (error?.code === "P0002" || error?.code === "42501") {
      return refused("blocked", "deliveryUnavailable");
    }
    if (error?.code === "23505" && error.message === "INSPECTION_ALREADY_ANSWERED") {
      return refused("blocked", "alreadyAnswered");
    }
    if (error?.code === "22023" && error.message === "INSPECTION_RESPONSE_INVALID") {
      return refused("error", "invalidResponse");
    }
    if (error) return { status: "uncertain" };

    const readback = await client.rpc("get_my_condition_inspection", { p_delivery_id: input.deliveryId });
    const receipt = readback.error ? null : readInspectionResponseReceipt(readback.data, input);
    if (!receipt) return { status: "uncertain" };

    revalidatePath("/home/inspections");
    return { status: "success", receipt };
  } catch {
    return { status: "uncertain" };
  }
}
