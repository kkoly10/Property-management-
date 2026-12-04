"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { ActionState } from "@/lib/actions/state";
import { createClient } from "@/lib/supabase/server";

const reply = z.object({
  deliveryId: z.uuid(),
  decision: z.enum(["acknowledged", "disagreed"]),
  comment: z.string().trim().max(1000),
  operationId: z.uuid(),
});

export async function respondToInspection(_state: ActionState, form: FormData): Promise<ActionState> {
  const input = reply.safeParse(Object.fromEntries(form));
  if (!input.success || (input.data.decision === "disagreed" && !input.data.comment)) {
    return { status: "error", message: "Choose a response and describe any disagreement in 1,000 characters or fewer." };
  }
  const client = await createClient();
  const { error } = await client.rpc("respond_to_condition_inspection", {
    p_delivery_id: input.data.deliveryId, p_decision: input.data.decision,
    p_comment: input.data.comment, p_operation_id: input.data.operationId,
  });
  if (error) return { status: "error", message: error.message === "INSPECTION_ALREADY_ANSWERED"
    ? "A response is already recorded. Reload to see it." : "The response could not be recorded. Check access and try again." };
  revalidatePath("/home/inspections");
  return { status: "success", message: "Response recorded." };
}
