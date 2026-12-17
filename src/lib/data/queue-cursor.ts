import { z } from "zod";

export function queueRecordId(value: unknown) {
  const id = z.uuid().safeParse(value);
  return id.success ? id.data : null;
}

export function queueCursorId(value: unknown, view: string) {
  if (typeof value !== "string" || !value.startsWith(view + ".")) return null;
  return queueRecordId(value.slice(view.length + 1));
}

export function rentalQueueInput(
  query: { view?: string; after?: string; ref?: string } | undefined, prefix: "INQ" | "TOUR" | "APP",
) {
  const view = query?.view === "history" ? "history" : "open";
  const reference = typeof query?.ref === "string" && query.ref.startsWith(prefix + "-")
    && /^(INQ|TOUR|APP)-[A-F0-9]{12}$/.test(query.ref) ? query.ref : null;
  return { view, reference, afterId: queueCursorId(query?.after, view) } as const;
}
