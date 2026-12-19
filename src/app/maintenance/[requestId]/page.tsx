import Link from "next/link";
import { ArrowLeft, CalendarDays, Camera, CircleAlert, KeyRound, MapPin } from "lucide-react";
import { notFound } from "next/navigation";
import { LivingRequestProgress } from "@/components/living/living-request-progress";
import { LivingShell } from "@/components/living/living-shell";
import { StaffAvatar } from "@/components/staff/staff-avatar";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { getResidentMaintenanceDetail } from "@/lib/data/maintenance";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { formatWorkOrderVisitTime } from "@/lib/operations/work-order-visits";
import { portalHref } from "@/lib/portal-href";
import { maintenanceCategoryLabel, maintenanceCopy, maintenanceStatuses } from "@/lib/operations/resident-maintenance-copy";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Maintenance request", "Solicitud de mantenimiento");

export const dynamic = "force-dynamic";

function VisitWindow({ start, end, timeZone, locale }: { start: string; end: string; timeZone?: string; locale: AuthEntryLocale }) {
  return <><time dateTime={start}>{formatWorkOrderVisitTime(start, timeZone, locale)}</time>
    {maintenanceCopy[locale].visitRange}<time dateTime={end}>{formatWorkOrderVisitTime(end, timeZone, locale)}</time></>;
}

export default async function ResidentMaintenanceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ requestId: string }>;
  searchParams: Promise<{ lang?: string }>;
}) {
  const [{ requestId }, query] = await Promise.all([params, searchParams]);
  const locale = authEntryLocale(query.lang);
  const copy = maintenanceCopy[locale];
  const statusLabel = maintenanceStatuses[locale];
  const result = await getResidentMaintenanceDetail(requestId);
  if (!result.item && result.mode !== "error") notFound();
  const { item, scheduledVisit, latestVisitUpdate: visit, completionNote, assignedStaff } = result;
  const replacement = visit?.action === "reschedule" && visit.scheduledStart && visit.scheduledEnd
    ? { start: visit.scheduledStart, end: visit.scheduledEnd } : null;
  const recordedReplacement = replacement && (replacement.start !== scheduledVisit?.start || replacement.end !== scheduledVisit?.end)
    ? replacement : null;
  const formatPropertyTime = (value: string) => formatWorkOrderVisitTime(value, item?.propertyTimeZone, locale);

  return (
    <LivingShell locale={locale} maxWidth="max-w-3xl">
      <div lang={locale} className="space-y-6">
        <Link href={portalHref("/maintenance", locale)} className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="h-4 w-4" />
          {copy.requests}
        </Link>

        {result.mode === "error" ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.unavailableDetail}</AlertTitle>
            <AlertDescription>{copy.tryAgain} {copy.requestReference} {result.requestId}.</AlertDescription>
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
                {item.propertyName} · {copy.unit} {item.unitCode}
              </p>
            </header>

            <LivingRequestProgress locale={locale} status={item.residentVisibleStatus} />

            {assignedStaff ? <section className="rounded-xl border bg-card p-5" aria-label={copy.assignedStaff[assignedStaff.role]}>
              <div className="flex items-center gap-4">
                <StaffAvatar membershipId={assignedStaff.membershipId} name={assignedStaff.name} hasPhoto={assignedStaff.hasPhoto}
                  size="lg" alt={copy.staffPhotoAlt(assignedStaff.name)} />
                <div className="min-w-0">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{copy.assignedStaff[assignedStaff.role]}</p>
                  <p className="truncate text-base font-semibold">{assignedStaff.name ?? copy.staffRole[assignedStaff.role]}</p>
                  {assignedStaff.name ? <p className="text-sm text-muted-foreground">{copy.staffRole[assignedStaff.role]}</p> : null}
                </div>
              </div>
              {assignedStaff.role === "technician" ? <p className="mt-3 border-t pt-3 text-xs leading-5 text-muted-foreground">{copy.staffVerify}</p> : null}
            </section> : null}

            {completionNote ? <section className="space-y-2 rounded-xl border bg-card p-5" aria-label={copy.completionNote}>
              <h2 className="font-semibold">{copy.completionNote}</h2>
              <p className="whitespace-pre-line text-sm leading-6">{completionNote.note}</p>
              <p className="text-xs text-muted-foreground"><time dateTime={completionNote.updatedAt}>{formatPropertyTime(completionNote.updatedAt)}</time></p>
            </section> : null}

            {scheduledVisit ? <section className="space-y-2 rounded-xl border bg-card p-5" aria-label={copy.scheduledVisit}>
              <h2 className="font-semibold">{copy.scheduledVisit}</h2>
              <p className="text-sm"><VisitWindow {...scheduledVisit} timeZone={item.propertyTimeZone} locale={locale} /></p>
            </section> : null}

            {visit ? <section className="space-y-2 rounded-xl border bg-card p-5" aria-label={copy.visitUpdate}>
              <h2 className="font-semibold">{copy.latestVisit}</h2>
              <p className="text-sm">{copy.visitLabels[visit.action]} · <time dateTime={visit.recordedAt}>{formatPropertyTime(visit.recordedAt)}</time></p>
              {recordedReplacement ? (
                <p className="text-sm">
                  {copy.replacement} <VisitWindow {...recordedReplacement} timeZone={item.propertyTimeZone} locale={locale} />
                </p>
              ) : null}
            </section> : null}

            <section className="overflow-hidden rounded-[1.05rem] border bg-card">
              <div className="border-b px-5 py-4 sm:px-6">
                <p className="text-sm font-semibold">{copy.reportDetails}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {maintenanceCategoryLabel(item.category, locale)} · {copy.submitted} <time dateTime={item.createdAt}>{formatPropertyTime(item.createdAt)}</time>
                </p>
              </div>
              <div className="px-5 py-5 sm:px-6">
                <p className="whitespace-pre-wrap text-sm leading-7">{item.description}</p>
                <dl className="mt-5 divide-y border-y">
                  <div className="grid gap-1 py-3 sm:grid-cols-[170px_minmax(0,1fr)]">
                    <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><Camera aria-hidden="true" className="h-4 w-4" />{copy.photos}</dt>
                    <dd className="text-sm">{copy.photoCount(item.evidenceCount)} {copy.attached(item.evidenceCount)}</dd>
                  </div>
                  <div className="grid gap-1 py-3 sm:grid-cols-[170px_minmax(0,1fr)]">
                    <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><KeyRound aria-hidden="true" className="h-4 w-4" />{copy.access}</dt>
                    <dd className="text-sm">{item.accessPermission ?? copy.none}</dd>
                  </div>
                  <div className="grid gap-1 py-3 sm:grid-cols-[170px_minmax(0,1fr)]">
                    <dt className="flex items-center gap-2 text-xs font-medium text-muted-foreground"><CalendarDays aria-hidden="true" className="h-4 w-4" />{copy.preferred}</dt>
                    <dd className="text-sm">
                      {item.preferredTimes.length ? (
                        <ul className="space-y-1">
                          {item.preferredTimes.map(({ start, end }, index) => (
                            <li key={`${start}/${end}/${index}`}><VisitWindow start={start} end={end} timeZone={item.propertyTimeZone} locale={locale} /></li>
                          ))}
                        </ul>
                      ) : copy.noPreferred}
                    </dd>
                  </div>
                </dl>
              </div>
            </section>

            <Alert variant="info">
              <CircleAlert aria-hidden="true" className="h-5 w-5" />
              <AlertTitle>{copy.triageTitle}</AlertTitle>
              <AlertDescription>{copy.triageDescription}</AlertDescription>
            </Alert>
          </>
        ) : null}
      </div>
    </LivingShell>
  );
}
