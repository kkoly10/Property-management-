"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { normalizeInspectionResponseComment, readInspectionResponseReceipt } from "@/lib/tenancies/condition-inspection";

const reply = z.object({
  deliveryId: z.uuid(),
  expectedActorId: z.uuid(),
  decision: z.enum(["acknowledged", "disagreed"]),
  comment: z.string().transform(normalizeInspectionResponseComment).pipe(z.string().max(1000)),
  operationId: z.uuid(),
});

const invalidResponse = "Choose a response and describe any disagreement in 1,000 characters or fewer.";

export type InspectionResponseResult =
  | { status: "success"; receipt: NonNullable<ReturnType<typeof readInspectionResponseReceipt>> }
  | { status: "error" | "blocked"; message: string }
  | { status: "uncertain" };

export async function respondToInspection(form: FormData): Promise<InspectionResponseResult> {
  const parsed = reply.safeParse(Object.fromEntries(form));
  if (!parsed.success || (parsed.data.decision === "disagreed" && !parsed.data.comment)) {
    return { status: "error", message: invalidResponse };
  }
  const input = parsed.data;

  try {
    const client = await createClient();
    const { data: auth, error: authError } = await client.auth.getUser();
    if (authError || auth.user?.id !== input.expectedActorId) {
      return { status: "blocked", message: "The signed-in account changed. Reopen the report with the intended account." };
    }

    const { error } = await client.rpc("respond_to_condition_inspection", {
      p_delivery_id: input.deliveryId, p_decision: input.decision, p_comment: input.comment, p_operation_id: input.operationId,
    });
    if (error?.code === "P0002" || error?.code === "42501") {
      return { status: "blocked", message: "This inspection is unavailable to the signed-in account." };
    }
    if (error?.code === "23505" && error.message === "INSPECTION_ALREADY_ANSWERED") {
      return { status: "blocked", message: "A response is already recorded. Open the report to see it." };
    }
    if (error?.code === "22023" && error.message === "INSPECTION_RESPONSE_INVALID") {
      return { status: "error", message: invalidResponse };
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
