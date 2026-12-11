import type { PaymentSummaryItem } from "@/lib/data/finance";
import { queueRecordId } from "@/lib/data/queue-cursor";

export const paymentRegisterPageSize = 25;
export const paymentReferenceLimit = 160;

export type PaymentRegisterQuery = { paymentReference?: string; paymentAfter?: string };
export type PaymentRegisterPage = ReturnType<typeof paymentRegisterPage>;

function byReceived(left: PaymentSummaryItem, right: PaymentSummaryItem) {
  // Retain the register's existing priority for entries without a received date.
  const leftTime = left.receivedAt === null ? Infinity : Date.parse(left.receivedAt);
  const rightTime = right.receivedAt === null ? Infinity : Date.parse(right.receivedAt);
  return rightTime - leftTime || right.paymentId.localeCompare(left.paymentId);
}

function cursorDate(payment: PaymentSummaryItem) {
  return payment.receivedAt ?? "unrecorded";
}

export function paymentRegisterInput(query: PaymentRegisterQuery) {
  const validReference = query.paymentReference === undefined || typeof query.paymentReference === "string"
    && query.paymentReference.trim().length <= paymentReferenceLimit;
  const reference = validReference ? query.paymentReference?.trim() ?? "" : "";
  const [view, cursorId, ...cursorTimestamp] = typeof query.paymentAfter === "string" ? query.paymentAfter.split(".") : [];
  const after = view === "payments" ? queueRecordId(cursorId) : null;
  const received = cursorTimestamp.join(".");
  const invalidPage = query.paymentAfter !== undefined && (!after || received.length === 0 || received.length > 48);
  return { after, afterDate: after && !invalidPage ? received : null, reference, validReference, invalidPage };
}

export function paymentRegisterPage(payments: PaymentSummaryItem[], query: PaymentRegisterQuery) {
  const input = paymentRegisterInput(query);
  const key = input.reference.toLowerCase();
  const matched = input.validReference ? payments.filter((payment) => !key
    || payment.publicReference.toLowerCase() === key || payment.externalReference?.toLowerCase() === key).toSorted(byReceived) : [];
  const position = input.after ? matched.findIndex((payment) => payment.paymentId === input.after
    && cursorDate(payment) === input.afterDate) : -1;
  const invalidPage = query.paymentAfter !== undefined && position < 0;
  const start = position + 1;
  const items = invalidPage ? [] : matched.slice(start, start + paymentRegisterPageSize);

  return { ...input, invalidPage, items, total: matched.length, start,
    next: start + items.length < matched.length ? items.at(-1) : undefined };
}

export function paymentRegisterCounts(payments: PaymentSummaryItem[]) {
  return {
    collected: payments.filter(({ status }) => ["succeeded", "partially_refunded", "refunded"].includes(status)).length,
    review: new Set(payments.filter((payment) => {
      const statusReview = ["pending", "created", "failed", "returned"].includes(payment.status);
      const unappliedMinor = payment.unappliedMinor ?? (payment.amountMinor - (payment.allocatedMinor ?? 0));
      return statusReview || (["succeeded", "partially_refunded"].includes(payment.status) && unappliedMinor > 0);
    }).map(({ paymentId }) => paymentId)).size,
  };
}

export function paymentRegisterHref(reference: string, cursor?: PaymentSummaryItem, retained?: URLSearchParams) {
  const search = new URLSearchParams(retained);
  if (reference) search.set("paymentReference", reference);
  if (cursor) search.set("paymentAfter", `payments.${cursor.paymentId}.${cursorDate(cursor)}`);
  return `/app/payments${search.size ? `?${search}` : ""}#recent-payments`;
}
