import { NextResponse } from "next/server";
import { getStandaloneAgreementIssueOptionsPage } from "@/lib/data/rental-agreements";
import { originForRequestHost } from "@/lib/runtime/host";
import { standaloneAgreementOptionsRequestSchema } from "@/lib/validation/standalone-agreement-options";

function reply(data: unknown, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  const requestOrigin = originForRequestHost(request.headers.get("host"), url.protocol) ?? url.origin;
  if (origin && origin !== requestOrigin) return reply({ error: "Open agreement signing in this workspace." }, 403);

  const parsed = standaloneAgreementOptionsRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reply({ error: "Check the agreement options and try again." }, 400);
  const { organizationId, ...input } = parsed.data;
  const result = await getStandaloneAgreementIssueOptionsPage(organizationId, input);
  switch (result.mode) {
    case "ready": return reply(result);
    case "signedOut": return reply({ mode: result.mode, error: "Sign in to load agreement options." }, 401);
    case "workspaceChanged": return reply({ mode: result.mode, error: "Open agreement signing in the selected workspace." }, 409);
    case "mfaRequired": return reply({ mode: result.mode, error: "Verify with MFA to load agreement options." }, 403);
    case "forbidden": return reply({ mode: result.mode, error: "These agreement options are unavailable." }, 403);
    case "error": return reply({ mode: result.mode, error: "Agreement options could not be loaded.", requestId: result.requestId }, 503);
    default: return reply({ mode: result.mode, error: "Agreement options could not be loaded." }, 503);
  }
}
