import Link from "next/link";
import { ArrowLeft, CalendarDays, Camera, CircleAlert, KeyRound, MapPin } from "lucide-react";
import { notFound } from "next/navigation";
import { LivingRequestProgress } from "@/components/living/living-request-progress";
import { LivingShell } from "@/components/living/living-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { getResidentMaintenanceDetail } from "@/lib/data/maintenance";
import { formatWorkOrderVisitTime, visitLabels } from "@/lib/operations/work-order-visits";

export const dynamic = "force-dynamic";

const statusLabel: Record<string, string> = {
  submitted: "Submitted",
  reviewed: "Reviewed",
  scheduled: "Scheduled",
  being_repaired: "Being repaired",
  waiting_for_confirmation: "Waiting for confirmation",
  completed: "Completed",
  closed: "Closed",
  canceled: "Canceled",
};

function VisitWindow({ start, end, timeZone }: { start: string; end: string; timeZone?: string }) {
  return <><time dateTime={start}>{formatWorkOrderVisitTime(start, timeZone)}</time>
    {" to "}<time dateTime={end}>{formatWorkOrderVisitTime(end, timeZone)}</time></>;
}

export default async function ResidentMaintenanceDetailPage({
  params,
}: {
  params: Promise<{ requestId: string }>;
}) {
  const { requestId } = await params;
  const result = await getResidentMaintenanceDetail(requestId);
  if (!result.item && result.mode !== "error") notFound();
  const { item, scheduledVisit, latestVisitUpdate: visit } = result;
  const replacement = visit?.action === "reschedule" && visit.scheduledStart && visit.scheduledEnd
    ? { start: visit.scheduledStart, end: visit.scheduledEnd } : null;
  const recordedReplacement = replacement && (replacement.start !== scheduledVisit?.start || replacement.end !== scheduledVisit?.end)
    ? replacement : null;
  const formatPropertyTime = (value: string) => formatWorkOrderVisitTime(value, item?.propertyTimeZone);

  return (
    <LivingShell maxWidth="max-w-3xl">
      <div className="space-y-6">
        <Link href="/maintenance" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          Requests
        </Link>

        {result.mode === "error" ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>Request unavailable</AlertTitle>
            <AlertDescription>Refresh and try again. Request {result.requestId}.</AlertDescription>
          </Alert>
        ) : null}

        {item ? (
          <>
            <header>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant={item.residentVisibleStatus === "completed" ? "success" : ["closed", "canceled"].includes(item.residentVisibleStatus) ? "neutral" : "info"}>
                  {statusLabel[item.residentVisibleStatus] ?? item.residentVisibleStatus}
                </Badge>
                <span className="font-mono text-xs text-muted-foreground">{item.publicReference}</span>
              </div>
              <h1 className="mt-3 text-[1.9rem] font-semibold leading-[1.12] tracking-[-0.04em] sm:text-[2.15rem]">{item.title}</h1>
              <p className="mt-2 flex items-center gap-2 text-sm text-muted-foreground">
                <MapPin aria-hidden="true" className="h-4 w-4" />
                {item.propertyName} · Unit {item.unitCode}
              </p>
            </header>

            <LivingRequestProgress status={item.residentVisibleStatus} />

            {scheduledVisit ? <section className="space-y-2 rounded-xl border bg-card p-5" aria-label="Scheduled visit">
              <h2 className="font-semibold">Scheduled visit</h2>
              <p className="text-sm"><VisitWindow {...scheduledVisit} timeZone={item.propertyTimeZone} /></p>
            </section> : null}

            {visit ? <section className="space-y-2 rounded-xl border bg-card p-5" aria-label="Visit update">
              <h2 className="font-semibold">Latest recorded visit update</h2>
              <p className="text-sm">{visitLabels[visit.action]} · <time dateTime={visit.recordedAt}>{formatPropertyTime(visit.recordedAt)}</time></p>
              {recordedReplacement ? (
                <p className="text-sm">
                  Recorded replacement window <VisitWindow {...recordedReplacement} timeZone={item.propertyTimeZone} />
                </p>
              ) : null}
            </section> : null}

            <section className="overflow-hidden rounded-[1.05rem] border bg-card">
              <div className="border-b px-5 py-4 sm:px-6">
                <p className="text-sm font-semibold">What you reported</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {item.category.replaceAll("_", " ")} · submitted <time dateTime={item.createdAt}>{formatPropertyTime(item.createdAt)}</time>
                </p>
              </div>
              <div className="px-5 py-5 sm:px-6">
                <p className="whitespace-pre-wrap text-sm leading-7">{item.description}</p>
                <dl className="mt-5 divide-y border-y">
                  <div className="grid gap-1 py-3 sm:grid-cols-[170px_minmax(0,1fr)]">
                    <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><Camera aria-hidden="true" className="h-4 w-4" />Photos</dt>
                    <dd className="text-sm">{item.evidenceCount} {item.evidenceCount === 1 ? "photo" : "photos"} attached</dd>
                  </div>
                  <div className="grid gap-1 py-3 sm:grid-cols-[170px_minmax(0,1fr)]">
                    <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><KeyRound aria-hidden="true" className="h-4 w-4" />Access instructions</dt>
                    <dd className="text-sm">{item.accessPermission ?? "None recorded"}</dd>
                  </div>
                  <div className="grid gap-1 py-3 sm:grid-cols-[170px_minmax(0,1fr)]">
                    <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><CalendarDays aria-hidden="true" className="h-4 w-4" />Preferred visits</dt>
                    <dd className="text-sm">
                      {item.preferredTimes.length ? (
                        <ul className="space-y-1">
                          {item.preferredTimes.map(({ start, end }, index) => (
                            <li key={`${start}/${end}/${index}`}><VisitWindow start={start} end={end} timeZone={item.propertyTimeZone} /></li>
                          ))}
                        </ul>
                      ) : "No preferred window recorded"}
                    </dd>
                  </div>
                </dl>
              </div>
            </section>

            <Alert variant="info">
              <CircleAlert aria-hidden="true" className="h-5 w-5" />
              <AlertTitle>Your property team controls the official triage priority</AlertTitle>
              <AlertDescription>Status updates appear here without exposing private vendor details, internal notes, or cost information.</AlertDescription>
            </Alert>
          </>
        ) : null}
      </div>
    </LivingShell>
  );
}
