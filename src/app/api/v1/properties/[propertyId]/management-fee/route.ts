import { NextResponse } from "next/server";
import { z } from "zod";
import { getPropertyManagementFee } from "@/lib/data/management-fees";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { originForRequestHost } from "@/lib/runtime/host";
import { createClient } from "@/lib/supabase/server";
import { managementFeeCommandSchema, managementFeeQuerySchema } from "@/lib/validation/management-fees";

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
type Params = { params: Promise<{ propertyId: string }> };

/** The fee policy and what it would charge for the chosen period. */
export async function GET(request: Request, { params }: Params) {
  const { propertyId } = await params;
  const query = managementFeeQuerySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!z.uuid().safeParse(propertyId).success || !query.success) return reply({ error: "Choose a start and end date." }, 400);
  if ((await getActiveOrganizationId()) !== query.data.organizationId) return reply({ error: "Open this page in the selected workspace." }, 409);
  const read = await getPropertyManagementFee(query.data.organizationId, propertyId, query.data.periodStart, query.data.periodEnd);
  if (read.mode === "denied") return reply({ error: "Finance access is required." }, 403);
  if (read.mode === "error") return reply({ error: "The management fee could not be loaded. Try again." }, 503);
  return reply(read.fee);
}

const MESSAGES: Array<[string, number, string]> = [
  ["PROPERTY_SCOPE_DENIED", 403, "Only people who manage both owners and finances for this property can change its fee."],
  ["PROPERTY_NOT_FOUND", 404, "That property was not found in this workspace."],
  ["MANAGEMENT_FEE_NOT_FOUND", 404, "That fee was not found."],
  ["VERSION_CONFLICT", 409, "Someone changed this fee since you opened the page. Refresh and try again."],
  ["MANAGEMENT_FEE_CHANGED", 409, "Income for this period changed since you checked. Check the fee again before posting."],
  ["MANAGEMENT_FEE_PERIOD_OVERLAP", 409, "A fee is already posted for part of this period. Reverse it first, or choose another period."],
  ["MANAGEMENT_FEE_ALREADY_REVERSED", 409, "This fee was already reversed."],
  ["IDEMPOTENCY_CONFLICT", 409, "This retry does not match the saved change. Refresh to see it."],
  ["COMMAND_IN_PROGRESS", 409, "This change is still being saved. Try again in a moment."],
  ["MANAGEMENT_FEE_PERIOD_NOT_OVER", 422, "You can post a fee only for a period that has ended."],
  ["INVALID_MANAGEMENT_FEE_PERIOD", 422, "Choose a period of up to one year, with the end on or after the start."],
  ["NO_MANAGEMENT_FEE_POLICY", 422, "Set the fee for this property first."],
  ["NO_MANAGEMENT_FEE_DUE", 422, "There is no fee to charge for this period."],
  ["INVALID_MANAGEMENT_FEE", 422, "Check the fee details and try again."],
];

/** Set the fee policy, post the fee for a period, or reverse a posted fee. */
export async function POST(request: Request, { params }: Params) {
  const { propertyId } = await params;
  const origin = request.headers.get("origin");
  const url = new URL(request.url);
  const requestOrigin = originForRequestHost(request.headers.get("host"), url.protocol) ?? url.origin;
  if (origin && origin !== requestOrigin) return reply({ error: "Return to this workspace to change the fee." }, 403);
  const idempotencyKey = request.headers.get("idempotency-key") ?? "";
  const parsed = managementFeeCommandSchema.safeParse(await request.json().catch(() => null));
  if (!z.uuid().safeParse(propertyId).success || !parsed.success || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
    return reply({ error: parsed.success ? "Refresh the page and try again." : parsed.error.issues[0]?.message ?? "Check the fee details." }, 400);
  }
  const input = parsed.data;
  if ((await getActiveOrganizationId()) !== input.organizationId) return reply({ error: "Open this page in the selected workspace and try again." }, 409);
  const client = await createClient();
  const { data, error } = input.action === "policy"
    ? await client.rpc("set_management_fee_policy", {
      p_organization_id: input.organizationId, p_property_id: propertyId, p_fee_kind: input.feeKind, p_rate_bps: input.rateBps,
      p_flat_minor: input.flatMinor, p_expected_version: input.expectedVersion, p_idempotency_key: idempotencyKey,
    })
    : input.action === "post"
      ? await client.rpc("post_management_fee", {
        p_organization_id: input.organizationId, p_property_id: propertyId, p_period_start: input.periodStart,
        p_period_end: input.periodEnd, p_expected_amount_minor: input.expectedAmountMinor, p_idempotency_key: idempotencyKey,
      })
      : await client.rpc("reverse_management_fee", {
        p_organization_id: input.organizationId, p_posting_id: input.postingId, p_reason: input.reason, p_idempotency_key: idempotencyKey,
      });
  if (!error && data) return reply(data);
  const match = MESSAGES.find(([code]) => error?.message?.includes(code));
  return match ? reply({ error: match[2] }, match[1]) : reply({ error: "The fee could not be saved. Try again." }, 503);
}
