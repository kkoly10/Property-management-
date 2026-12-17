import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { reconciliationResolutionActorHeader, resolveReconciliationExceptionSchema } from "@/lib/validation/finance";

const reject = (error: string, status: number) => NextResponse.json({ error, code: "RECONCILIATION_RESOLUTION_REJECTED" }, { status });
const unconfirmed = () => NextResponse.json({
  error: "The resolution response could not be confirmed. Retry the same resolution to recover its result.",
  code: "RECONCILIATION_RESOLUTION_UNCONFIRMED",
}, { status: 503 });

export async function POST(request: Request, { params }: { params: Promise<{ exceptionId: string }> }) {
  const exceptionId = z.uuid().safeParse((await params).exceptionId);
  if (!exceptionId.success) return reject("That reconciliation exception was not found.", 404);
  const parsed = resolveReconciliationExceptionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reject(parsed.error.issues[0]?.message ?? "Check the resolution details.", 400);

  try {
    const supabase = await createClient();
    const { data: auth, error: authError } = await supabase.auth.getUser();
    if (authError || !auth.user) return reject("Sign in to resolve this exception.", 401);

    const resolution = parsed.data;
    const actorId = request.headers.get(reconciliationResolutionActorHeader);
    if (actorId !== null && (actorId !== auth.user.id || resolution.organizationId !== await getActiveOrganizationId())) {
      return reject("The signed-in account or workspace changed. Reopen this exception before continuing.", 409);
    }

    const { data, error } = await supabase.rpc("resolve_reconciliation_exception", {
      p_organization_id: resolution.organizationId,
      p_reconciliation_exception_id: exceptionId.data,
      p_resolution: resolution.resolution,
      p_evidence: resolution.evidence ?? null,
      p_idempotency_key: request.headers.get("idempotency-key") ?? crypto.randomUUID(),
    });

    if (error || !data) {
      const code = error?.message;
      if (code === "FINANCE_SCOPE_DENIED") return reject("You do not have finance access for this organization.", 403);
      if (code === "RECONCILIATION_EXCEPTION_NOT_FOUND") return reject("That reconciliation exception was not found.", 404);
      if (code === "EXCEPTION_ALREADY_RESOLVED") return reject("This exception has already been resolved or waived.", 409);
      if (code === "EXCEPTION_ALREADY_ESCALATED") return reject("This exception is already escalated.", 409);
      if (code === "IDEMPOTENCY_CONFLICT") return reject("This retry no longer matches the original resolution.", 409);
      if (code === "RESOLUTION_EVIDENCE_REQUIRED") return reject("Record an evidence note when resolving or waiving an exception.", 422);
      if (code === "RESOLUTION_EVIDENCE_INVALID") return reject("The evidence note must be between 8 and 1000 characters.", 422);
      if (code === "INVALID_RESOLUTION") return reject("Choose resolve, waive, or escalate.", 422);
      if (code === "INVALID_IDEMPOTENCY_KEY") return reject("Use a valid idempotency key.", 400);
      return unconfirmed();
    }

    return NextResponse.json(data);
  } catch {
    return unconfirmed();
  }
}
