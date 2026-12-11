import type { PaymentSummaryItem } from "@/lib/data/finance";
import { queueRecordId } from "@/lib/data/queue-cursor";

export const paymentRegisterPageSize = 25;
export const paymentReferenceLimit = 160;

export type PaymentRegisterQuery = { paymentReference?: string; paymentAfter?: string };
export type PaymentRegisterPage = ReturnType<typeof paymentRegisterPage>;

function receivedMilliseconds(value: string) {
  if (value === "infinity") return Infinity;
  if (value === "-infinity") return -Infinity;
  return Date.parse(value);
}

function receivedMicroseconds(value: string) {
  const fraction = /\.(\d{1,6})(?:Z|[+-]\d{2}:\d{2})$/i.exec(value)?.[1] ?? "";
  return Number(fraction.padEnd(6, "0"));
}

function byReceived(left: PaymentSummaryItem, right: PaymentSummaryItem) {
  const byId = () => right.paymentId.localeCompare(left.paymentId);
  if (left.receivedAt === right.receivedAt) return byId();
  if (left.receivedAt === null) return -1;
  if (right.receivedAt === null) return 1;

  // Postgres retains six fractional digits. Compare normalized instants first,
  // then recover precision within the same millisecond before breaking UUID ties.
  return receivedMilliseconds(right.receivedAt) - receivedMilliseconds(left.receivedAt)
    || receivedMicroseconds(right.receivedAt) - receivedMicroseconds(left.receivedAt)
    || byId();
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
