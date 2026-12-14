import { NextResponse } from "next/server";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getOrganizationContext } from "@/lib/organization/context";
import { getRentalListingPublicationState } from "@/lib/data/rental-listings";
import { mixedHomeInventoryCode, mixedHomeInventoryCopy } from "@/lib/tenancies/rental-inventory";
import {
  rentalListingPublicationReceiptSchema, rentalListingPublicationTargetSchema, rentalListingPublishActorHeader,
  rentalListingPublishReceiptHeader, rentalListingPublishRejectionHeader, rentalListingStatusSchema,
} from "@/lib/validation/rental-listing";

const reply = (body: unknown, status: number, headers?: Record<string, string>) => NextResponse.json(body, {
  status, headers: { "Cache-Control": "private, no-store", ...headers },
});

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const target = rentalListingPublicationTargetSchema.safeParse({
    organizationId: query.get("organizationId"), unitId: query.get("unitId"), listingId: query.get("listingId"),
    actorId: request.headers.get(rentalListingPublishActorHeader),
  });
  if (!target.success) return reply({ error: "Check the listing status request." }, 400);
  const result = await getRentalListingPublicationState(target.data);
  if (result.mode === "ready") return reply(result.listing, 200);
  if (result.mode === "unavailable") return reply({ error: "This listing is unavailable in the current workspace." }, 404);
  return reply({ error: "The current listing could not be checked. Try again." }, 503);
}

export async function POST(request: Request) {
  const parsed = rentalListingStatusSchema.safeParse(await request.json().catch(() => null));
  const operationKey = request.headers.get("idempotency-key");
  const expectedActor = request.headers.get(rentalListingPublishActorHeader);
  const bindPublication = expectedActor !== null && (!parsed.success || parsed.data.status === "published");
  const reject = (error: string, status: number) => reply({ error }, status,
    bindPublication ? { [rentalListingPublishRejectionHeader]: "true" } : undefined);
  const unconfirmed = () => reply({ error: "The status result could not be confirmed. Retry the same operation." }, 502);
  if (!parsed.success || !operationKey || operationKey.length < 8 || operationKey.length > 200) {
    return reject("Check the listing status request.", 400);
  }
  const context = await getOrganizationContext();
  if (context.state !== "active" || context.active.organizationId !== parsed.data.organizationId) {
    return reject("This rental workspace is unavailable.", 403);
  }
  const supabase = await createClient();
  const { data: auth, error: authError } = await supabase.auth.getUser();
  if (authError || !auth.user) return reject("Sign in to manage this listing.", 401);
  if (bindPublication && (!z.uuid().safeParse(expectedActor).success || auth.user.id !== expectedActor)) {
    return reject("Sign in as the original operator to finish publishing this listing.", 401);
  }
  const { data, error } = await supabase.rpc("set_rental_listing_status", {
    p_organization_id: parsed.data.organizationId,
    p_listing_id: parsed.data.listingId,
    p_expected_version: parsed.data.expectedVersion,
    p_status: parsed.data.status,
    p_idempotency_key: operationKey,
  });
  if (error || !data) {
    const message = error?.message ?? "";
    if (message === mixedHomeInventoryCode) return reject(mixedHomeInventoryCopy["en-US"], 422);
    if (error?.code === "42501") return reject("This listing is outside your rental scope.", 403);
    if (message.includes("LISTING_VERSION_CONFLICT")) return reject("This listing changed elsewhere. Reload before changing its status.", 409);
    if (message.includes("RENTAL_LISTING_PUBLIC_UNAVAILABLE")) return reject("This workspace is unavailable for public listings.", 422);
    if (message.includes("LISTING_AVAILABILITY_CONFLICT")) return reject("The advertised date overlaps a tenancy. Choose an available date before publishing.", 422);
    if (message.includes("LISTING_PHOTO_REQUIRED")) return reject("Add at least one scanner-clean photo before publishing.", 422);
    if (message.includes("LISTING_SUMMARY_REQUIRED")) return reject("Add a short listing description before publishing.", 422);
    if (message.includes("DISCOVERY_NOT_ENABLED")) return reject("Publish the listing as unlisted/shareable first. Discovery is a separate action after publication.", 422);
    if (message.includes("LISTING_STATUS_TRANSITION_INVALID") || message.includes("LISTING_CLOSED")) {
      return reject("That listing status change is not available.", 422);
    }
    if (message.includes("IDEMPOTENCY_CONFLICT")) return reject("This status operation was already used for another request.", 409);
    return unconfirmed();
  }
  if (bindPublication) {
    const receipt = rentalListingPublicationReceiptSchema.safeParse(data);
    if (!receipt.success || receipt.data.listingId !== parsed.data.listingId
      || receipt.data.version !== parsed.data.expectedVersion + 1) return unconfirmed();
    return reply(data, 200, { [rentalListingPublishReceiptHeader]: operationKey });
  }
  return reply(data, 200);
}
