import "server-only";

import { createClient } from "@/lib/supabase/server";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { assessmentDetail, assessmentQueue } from "@/lib/validation/enterprise-assessment";

function failure(message = "") {
  if (message === "MFA_STEP_UP_REQUIRED") return { mode: "mfa" } as const;
  if (message === "NOT_PLATFORM_ACTOR") return { mode: "forbidden" } as const;
  if (message === "ASSESSMENT_NOT_FOUND") return { mode: "not_found" } as const;
  return { mode: "error" } as const;
}

export async function getAssessmentQueue(history: boolean, cursor: { createdAt: string; id: string } | null) {
  if (!getPublicSupabaseConfig()) return { mode: "setup" } as const;
  try {
    const { data, error } = await (await createClient()).rpc("list_enterprise_assessments", {
      p_history: history,
      p_cursor_at: cursor?.createdAt ?? null,
      p_cursor_id: cursor?.id ?? null,
    });
    if (error) return failure(error.message);
    const queue = assessmentQueue.safeParse(data);
    return queue.success ? { mode: "ready", items: queue.data.items } as const : failure();
  } catch {
    return failure();
  }
}

export async function getAssessmentDetails(assessmentId: string) {
  if (!getPublicSupabaseConfig()) return { mode: "setup" } as const;
  try {
    const { data, error } = await (await createClient()).rpc("get_enterprise_assessment", { p_assessment_id: assessmentId });
    if (error) return failure(error.message);
    const assessment = assessmentDetail.safeParse(data);
    return assessment.success ? { mode: "ready", assessment: assessment.data } as const : failure();
  } catch {
    return failure();
  }
}
