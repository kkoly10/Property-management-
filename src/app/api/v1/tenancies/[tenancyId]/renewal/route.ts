import { NextResponse } from "next/server";
import { z } from "zod";
import { getOrganizationContext } from "@/lib/organization/context";
import { createClient } from "@/lib/supabase/server";
import { mixedHomeInventoryCode, mixedHomeInventoryCopy } from "@/lib/tenancies/rental-inventory";
import {
  readRenewalCommandReceipt, renewalCommand, renewalExpectedActorHeader, renewalOperationReceiptHeader, renewalRejectionHeader,
} from "@/lib/validation/tenancy-renewal";

const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store", ...headers } });
const reject = (body: { error: string; code?: string }, status: number) =>
  reply(body, status, { [renewalRejectionHeader]: "true" });
const unconfirmed = () => reply({ error: "The result could not be confirmed. Retry the same request." }, 502);

const renewalErrors: Record<string, string> = {
  [mixedHomeInventoryCode]: mixedHomeInventoryCopy["en-US"],
  RENEWAL_TERM_UNAVAILABLE: "The tenancy or its current term changed. Reopen the renewal before continuing.",
  RENEWAL_DATE_INVALID: "The renewed term must end on or after its start.",
  RENEWAL_FIRST_CHARGE_INVALID: "Confirm the first charge that follows the existing rent cadence.",
  RENEWAL_RENT_SCHEDULE_UNAVAILABLE: "Review the current rent schedule. A paused, conflicting, or past charge needs separate accounting review.",
  RENEWAL_DOCUMENT_NOT_READY: "Choose the current clean version of the signed renewal PDF.",
  RENEWAL_DOCUMENT_RESERVED: "This document is already reserved for a renewal.",
  RENEWAL_EFFECTIVE_DATE_UNAVAILABLE: "Apply the renewal within its term while the same household still holds possession.",
  RENEWAL_TENANCY_UNAVAILABLE: "The unit, receivable, or accounting book is unavailable.",
  RENEWAL_RENT_CHANGE_UNAVAILABLE: "Review the signed new amount, billing date, household, and future rent charges before scheduling.",
  INVALID_RENEWAL_REQUEST: "Check the dates, document, and confirmation.",
};

export async function POST(request: Request, { params }: { params: Promise<{ tenancyId: string }> }) {
  const id = z.uuid().safeParse((await params).tenancyId);
  if (!id.success) return reject({ error: "Tenancy unavailable." }, 404);
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return reject({ error: "Send the renewal as JSON." }, 415);
  }
  const parsed = renewalCommand.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return reject({ error: "Check the renewal dates, document, and confirmation." }, 422);
  const expectedActorId = request.headers.get(renewalExpectedActorHeader);
  if (expectedActorId !== null && !z.uuid().safeParse(expectedActorId).success) {
    return reject({ error: "Reopen the renewal with the original operator account." }, 422);
  }
  const command = parsed.data;
  try {
    const context = await getOrganizationContext();
    if (context.state === "error") return reply({ error: "Workspace unavailable. Retry this request." }, 503);
    if (context.state !== "active" || context.active.organizationId !== command.organizationId) {
      return reject({ error: "Select the original workspace and reopen this tenancy." }, 409);
    }

    const supabase = await createClient();
    if (expectedActorId !== null) {
      const { data: auth, error: authError } = await supabase.auth.getUser();
      if (authError?.name === "AuthRetryableFetchError") return unconfirmed();
      if (authError || auth.user?.id !== expectedActorId) {
        return reject({ error: "Sign in as the original operator to finish this renewal." }, 401);
      }
    }
    const scheduling = command.action === "schedule";
    const reviewedRevision = scheduling ? command.amendedRent?.expectedRevision : command.approvalRevision;
    const { data, error } = await supabase.rpc("transition_tenancy_renewal", {
      p_organization_id: context.active.organizationId,
      p_tenancy_id: id.data,
      p_action: command.action,
      p_operation_key: command.operationKey,
      p_renewal_id: scheduling ? null : command.renewalId,
      p_prior_lease_id: scheduling ? command.priorLeaseId : null,
      p_end_on: scheduling ? command.endOn : null,
      p_first_charge_on: scheduling ? command.firstChargeOn : null,
      p_document_version_id: scheduling ? command.documentVersionId : null,
      p_confirmed: scheduling,
      ...(reviewedRevision ? {
        p_amended_rent_minor: scheduling ? command.amendedRent?.amountMinor : null,
        p_expected_revision: reviewedRevision,
      } : {}),
    });
    if (error) {
      if (error.message === "WORKSPACE_NEW_WORK_UNAVAILABLE") return reject({ error: "This workspace has stopped accepting new lease terms." }, 409);
      if (error.code === "28000") return reject({ error: "Sign in again to update this renewal." }, 401);
      if (error.message === "MFA_REQUIRED") return reject({
        error: "Verify with your authenticator before updating the signed rent change.",
        ...(expectedActorId === null ? {} : { code: "MFA_REQUIRED" }),
      }, 403);
      if (error.message === "RENEWAL_OWNER_APPROVAL_REQUIRED") {
        return reject({ error: "The current verified workspace owner must record this signed rent change." }, 403);
      }
      if (error.code === "P0002" || error.code === "42501") return reject({ error: "Tenancy unavailable." }, 404);
      if (error.code === "23P01") return reject({ error: "Another tenancy already reserves part of the renewal term." }, 409);
      if (error.message === "RENEWAL_RETRY_CONFLICT") return reject({ error: "This retry differs from the original request. Reload the renewal." }, 409);
      if (error.code === "40001") return reject({ error: "The reviewed term changed. Reopen the renewal and review the signed terms again." }, 409);
      if (error.message === "RENEWAL_TERM_UNAVAILABLE") return reject({ error: renewalErrors[error.message] }, 409);
      if (error.message === "RENEWAL_DOCUMENT_NOT_READY") {
        if (scheduling) return reject({
          code: "RENEWAL_SOURCE_CHANGED",
          error: "The selected renewal PDF is no longer eligible. Choose a current clean PDF and confirm your review again.",
        }, 422);
        if (command.action === "apply") return reject({
          code: "RENEWAL_PIN_UNAVAILABLE",
          error: "The PDF reviewed for this scheduled renewal is no longer eligible. Cancel the scheduled renewal before reviewing a current clean PDF.",
        }, 422);
      }
      if (error.message === "RENEWAL_EFFECTIVE_DATE_UNAVAILABLE" && command.action === "apply" && command.approvalRevision) {
        return reject({ error: "Apply the signed rent change on its reviewed effective date in the property's local time while the tenancy is active." }, 422);
      }
      if (Object.hasOwn(renewalErrors, error.message)) return reject({ error: renewalErrors[error.message] }, 422);
    }
    const receipt = error ? null : readRenewalCommandReceipt(data, id.data, command);
    if (!receipt) return unconfirmed();
    return expectedActorId === null ? reply(receipt)
      : reply(receipt, 200, { [renewalOperationReceiptHeader]: command.operationKey });
  } catch {
    return unconfirmed();
  }
}
