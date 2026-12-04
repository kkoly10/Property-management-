import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { assessmentReceipt, assessmentSubmission } from "@/lib/validation/enterprise-assessment";

const MAX_BODY_BYTES = 4096;

const respond = (body: object, status: number) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request) {
  const operationKey = z.uuid().safeParse(request.headers.get("idempotency-key"));
  if (!operationKey.success) return respond({ error: "Start a new assessment and try again." }, 400);

  const secret = process.env.RENTAL_INQUIRY_RATE_LIMIT_SECRET?.trim();
  if (!secret || secret.startsWith("replace_") || secret.length < 32) {
    return respond({ error: "Assessment requests are temporarily unavailable." }, 503);
  }

  const source = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "";
  if (!isIP(source) && process.env.NODE_ENV === "production") {
    return respond({ error: "Assessment requests are temporarily unavailable." }, 503);
  }

  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return respond({ error: "The assessment is too large." }, 413);
  }
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json" || !request.body) {
    return respond({ error: "Send assessment details as JSON." }, 415);
  }
  const reader = request.body.getReader();
  const bytes = new Uint8Array(MAX_BODY_BYTES);
  let offset = 0;
  let payload: unknown;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (offset + chunk.value.byteLength > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return respond({ error: "The assessment is too large." }, 413);
      }
      bytes.set(chunk.value, offset);
      offset += chunk.value.byteLength;
    }
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)));
  } catch {
    return respond({ error: "The assessment could not be read. Check the details and try again." }, 400);
  } finally {
    reader.releaseLock();
  }
  const input = assessmentSubmission.safeParse(payload);
  if (!input.success) return respond({ error: "Check the contact and portfolio fields and try again." }, 400);

  const budgetKey = (scope: "ip" | "email", value: string) =>
    createHmac("sha256", secret).update(`enterprise-assessment:${scope}:${value}`).digest("hex");

  try {
    const data = input.data;
    const result = await createAdminClient().rpc("submit_enterprise_assessment", {
      p_operation_key: operationKey.data,
      p_company_name: data.companyName,
      p_contact_name: data.contactName,
      p_contact_email: data.contactEmail,
      p_regions: data.regions,
      p_unit_range: data.unitRange,
      p_property_range: data.propertyRange,
      p_current_system: data.currentSystem,
      p_needs: data.needs,
      p_contact_rate_key: budgetKey("email", data.contactEmail),
      p_source_rate_key: isIP(source) ? budgetKey("ip", source) : null,
    });
    if (result.error?.message === "IDEMPOTENCY_CONFLICT") {
      return respond({ error: "This request changed after submission. Review the details and try again." }, 409);
    }
    if (result.data?.rateLimited === true) return respond({ error: "Too many requests. Try again later." }, 429);
    const receipt = assessmentReceipt.safeParse(result.data);
    if (!result.error && receipt.success) return respond(receipt.data, 201);
  } catch {
    // Configuration and upstream failures use the same public response.
  }

  return respond({ error: "We couldn’t confirm receipt. Try again with the same details." }, 503);
}
