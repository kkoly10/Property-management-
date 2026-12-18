import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { RentalProperty } from "@/lib/data/homeowner-rentals";
import { rentalActivityHref, type getRentalUnitActivity } from "@/lib/data/rental-activity";
import { rentalWorkspaceCopy, spanishRentalActivityLabel } from "./rental-workspace-copy";

function activityDateFormat(timeZone: string, country: string, presentationLocale: AuthEntryLocale) {
  // Labelled with the zone: a landlord reading this away from the rental should not have to guess which clock.
  const options = { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" } as const;
  const locale = presentationLocale === "es-MX" || country === "MX" ? "es-MX" : country === "CA" ? "en-CA" : "en-US";
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" });
  }
}

function activityLabel(label: string, locale: AuthEntryLocale) {
  if (locale === "en-US") return label;
  return spanishRentalActivityLabel(label) ?? <span lang="en-US">{label}</span>;
}

function activityHref(unitId: string, locale: AuthEntryLocale, query: Record<string, string> = {}) {
  const search = new URLSearchParams(query);
  if (locale === "es-MX") search.set("lang", locale);
  return `/app/rentals/${unitId}${search.size ? `?${search}` : ""}#rental-activity`;
}

export function RentalActivityPanel({ activity, unitId, property, locale, isHistory }: {
  activity: Awaited<ReturnType<typeof getRentalUnitActivity>> | null;
  unitId: string;
  property: Pick<RentalProperty, "time_zone" | "country_code">;
  locale: AuthEntryLocale;
  isHistory: boolean;
}) {
  if (!activity || activity.mode === "unavailable") return null;
  const copy = rentalWorkspaceCopy[locale];
  const formatActivityDate = activityDateFormat(property.time_zone, property.country_code, locale);
  const activityList = activity.mode === "ready" ? activity : null;
  const activityItems = activity.mode === "event" ? [activity.event] : activityList?.events ?? [];
  const activityIssue = activity.mode === "invalidCursor" ? copy.activityPageUnavailable
    : activity.mode === "missingEvent" ? copy.activityEntryUnavailable
    : activity.mode === "historyUnavailable" ? copy.activityHistoryUnavailable
    : activity.mode === "error" ? copy.activityUnavailable : null;

  return (
    <section id="rental-activity" aria-labelledby="rental-activity-heading" className="space-y-4 rounded-xl border bg-card p-4 sm:p-6">
      <h2 id="rental-activity-heading" className="text-xl font-semibold">{copy.activity}</h2>
      {activityIssue ? <p role="alert" className="text-sm text-muted-foreground">{activityIssue}</p> : <>
        {activityList?.total != null ? <p className="text-sm text-muted-foreground">{copy.activityCount(activityList.total)}</p> : null}
        {activityList?.nextAction && <div className="flex flex-wrap items-center gap-3 rounded-lg bg-muted/45 p-3">
          <span className="text-sm font-medium">{copy.nextUp}</span>
          <Button asChild variant="outline" size="sm"><Link href={rentalActivityHref(unitId, activityList.nextAction)}>{activityLabel(activityList.nextAction.label, locale)}</Link></Button>
        </div>}
        {activityItems.length ? <ol className="divide-y border-y">
          {activityItems.map((event, index) => <li key={event.eventKey ?? index} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-3 text-sm">
            <div className="min-w-0 space-y-1">
              <Link className="font-medium underline-offset-4 hover:underline focus-visible:underline" href={rentalActivityHref(unitId, event)}>
                {activityLabel(event.label, locale)}
              </Link>
              {event.reference && <p className="break-words font-mono text-xs text-muted-foreground">{event.reference}</p>}
              {activityList && event.eventKey ? <Link className="inline-flex min-h-11 items-center text-xs underline-offset-4 hover:underline focus-visible:underline"
                href={activityHref(unitId, locale, { activityEvent: event.eventKey })}>
                {copy.viewActivityEntry}<span className="sr-only">, {activityLabel(event.label, locale)}</span>
              </Link> : null}
            </div>
            <time dateTime={event.occurredAt} className="text-xs text-muted-foreground">{formatActivityDate.format(new Date(event.occurredAt))}</time>
          </li>)}
        </ol> : <p className="text-sm text-muted-foreground">{isHistory ? copy.noOlderActivity : copy.noActivity}</p>}
      </>}
      {isHistory || activityList?.nextKey ? <div className="flex flex-wrap gap-2">
        {activityList?.nextKey ? <Button asChild variant="outline"><Link href={activityHref(unitId, locale,
          { activityAfter: activityList.nextKey })}>{copy.olderActivity}</Link></Button> : null}
        {isHistory ? <Button asChild variant="outline"><Link href={activityHref(unitId, locale)}>{copy.newestActivity}</Link></Button> : null}
      </div> : null}
    </section>
  );
}
