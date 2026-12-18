import { z } from "zod";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

export const visitAction = z.enum(["no_show", "reschedule", "parts_delay", "resume_after_parts"]);
export type VisitAction = z.infer<typeof visitAction>;
export const visitLabels: Record<VisitAction, string> = {
  no_show: "Missed vendor appointment",
  reschedule: "Rescheduled visit",
  parts_delay: "Waiting for parts",
  resume_after_parts: "Repair resumed",
};

const visitTimeOptions: Intl.DateTimeFormatOptions = {
  month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short",
};
const utcVisitTime = {
  "en-US": new Intl.DateTimeFormat("en-US", { ...visitTimeOptions, timeZone: "UTC" }),
  "es-MX": new Intl.DateTimeFormat("es-MX", { ...visitTimeOptions, timeZone: "UTC" }),
};

export function formatWorkOrderVisitTime(value: string, propertyTimeZone?: string, locale: AuthEntryLocale = "en-US"): string {
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return locale === "es-MX" ? "Hora no disponible" : "Time unavailable";
  try {
    if (propertyTimeZone) return new Intl.DateTimeFormat(locale, { ...visitTimeOptions, timeZone: propertyTimeZone }).format(time);
  } catch {
    // Older data may lack a supported property zone. UTC gives an explicit, stable fallback.
  }
  return utcVisitTime[locale].format(time);
}

/** A calendar day in the property's zone (UTC when the zone is missing or unsupported). */
export function formatPropertyDay(value: string, propertyTimeZone?: string, locale: AuthEntryLocale = "en-US"): string {
  const time = new Date(value);
  if (!Number.isFinite(time.getTime())) return locale === "es-MX" ? "Fecha no disponible" : "Date unavailable";
  const options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric", year: "numeric" };
  try {
    if (propertyTimeZone) return new Intl.DateTimeFormat(locale, { ...options, timeZone: propertyTimeZone }).format(time);
  } catch {
    // Same fallback as formatWorkOrderVisitTime.
  }
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(time);
}

export function deviceVisitWindow(start: string, end: string) {
  const startsAt = new Date(start);
  const endsAt = new Date(end);
  if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime()) || endsAt <= startsAt) return null;
  return { scheduledStart: startsAt.toISOString(), scheduledEnd: endsAt.toISOString() };
}

const timestamp = z.iso.datetime({ offset: true });

export const scheduledResidentVisitSchema = z.object({ start: timestamp, end: timestamp })
  .refine(({ start, end }) => Date.parse(end) > Date.parse(start));
export type ScheduledResidentVisit = z.infer<typeof scheduledResidentVisitSchema>;

export const visitUpdateSchema = z.object({
  action: visitAction,
  recordedAt: timestamp,
  scheduledStart: timestamp.nullable(),
  scheduledEnd: timestamp.nullable(),
});
export type VisitUpdate = z.infer<typeof visitUpdateSchema>;

export const visitHistorySchema = z.object({
  version: z.number().int().positive(), availableActions: z.array(visitAction).max(2), latestAction: visitAction.nullable(),
  events: z.array(visitUpdateSchema.extend({
    id: z.uuid(), reason: z.string(), previousStart: timestamp.nullable(), previousEnd: timestamp.nullable(),
  })).max(10),
  nextVersion: z.number().int().min(2).nullable(),
});

export const recordVisitSchema = z.strictObject({
  organizationId: z.uuid(), expectedVersion: z.number().int().positive(), operationId: z.uuid(),
  action: visitAction, reason: z.string().trim().min(3).max(500),
  scheduledStart: timestamp.nullable(), scheduledEnd: timestamp.nullable(),
}).superRefine((input, context) => {
  const { action, scheduledStart, scheduledEnd } = input;
  if (action === "reschedule" && (!scheduledStart || !scheduledEnd || Date.parse(scheduledEnd) <= Date.parse(scheduledStart))) {
    context.addIssue({ code: "custom", path: ["scheduledEnd"], message: "Choose a visit end after the start." });
  }
  if (action !== "reschedule" && (scheduledStart || scheduledEnd)) {
    context.addIssue({ code: "custom", path: ["scheduledStart"], message: "Use reschedule to change the appointment." });
  }
});
