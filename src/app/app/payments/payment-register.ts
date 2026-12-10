import type { PaymentSummaryItem } from "@/lib/data/finance";
import { queueRecordId } from "@/lib/data/queue-cursor";

const pageSize = 25;
export const paymentReferenceLimit = 160;

export type PaymentRegisterQuery = { paymentReference?: string; paymentAfter?: string };

function byReceived(left: PaymentSummaryItem, right: PaymentSummaryItem) {
  // Retain the register's existing priority for entries without a received date.
  const leftTime = left.receivedAt === null ? Infinity : Date.parse(left.receivedAt);
  const rightTime = right.receivedAt === null ? Infinity : Date.parse(right.receivedAt);
  return rightTime - leftTime || right.paymentId.localeCompare(left.paymentId);
}

function cursorDate(payment: PaymentSummaryItem) {
  return payment.receivedAt ?? "unrecorded";
}

export function paymentRegisterPage(payments: PaymentSummaryItem[], query: PaymentRegisterQuery) {
  const validReference = query.paymentReference === undefined || typeof query.paymentReference === "string"
    && query.paymentReference.trim().length <= paymentReferenceLimit;
  const reference = validReference ? query.paymentReference?.trim() ?? "" : "";
  const key = reference.toLowerCase();
  const matched = validReference ? payments.filter((payment) => !key
    || payment.publicReference.toLowerCase() === key || payment.externalReference?.toLowerCase() === key).toSorted(byReceived) : [];
  const [view, cursorId, ...cursorTimestamp] = typeof query.paymentAfter === "string" ? query.paymentAfter.split(".") : [];
  const after = view === "payments" ? queueRecordId(cursorId) : null;
  const received = cursorTimestamp.join(".");
  const position = after ? matched.findIndex((payment) => payment.paymentId === after
    && cursorDate(payment) === received) : -1;
  const invalidPage = query.paymentAfter !== undefined && position < 0;
  const start = position + 1;
  const items = invalidPage ? [] : matched.slice(start, start + pageSize);

  return { reference, validReference, invalidPage, after, items, total: matched.length, start,
    next: start + pageSize < matched.length ? items.at(-1) : undefined };
}

export function paymentRegisterHref(reference: string, cursor?: PaymentSummaryItem) {
  const search = new URLSearchParams();
  if (reference) search.set("paymentReference", reference);
  if (cursor) search.set("paymentAfter", `payments.${cursor.paymentId}.${cursorDate(cursor)}`);
  return `/app/payments${search.size ? `?${search}` : ""}#recent-payments`;
}
