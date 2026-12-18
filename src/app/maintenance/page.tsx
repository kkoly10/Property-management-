import Link from "next/link";
import { ArrowRight, Camera, CircleAlert, Clock3, Plus, ShieldCheck, Wrench } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { LivingShell } from "@/components/living/living-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";
import { maintenanceCategoryLabel, maintenanceCopy, maintenanceStatuses } from "@/lib/operations/resident-maintenance-copy";
import { getResidentMaintenanceWorkspace } from "@/lib/data/maintenance";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Maintenance requests", "Solicitudes de mantenimiento");

export const dynamic = "force-dynamic";

export default async function ResidentMaintenancePage({ searchParams }: { searchParams: Promise<{ view?: string; after?: string; lang?: string }> }) {
  const params = await searchParams;
  const locale = authEntryLocale(params.lang);
  const copy = maintenanceCopy[locale];
  const statusLabel = maintenanceStatuses[locale];
  const view = params.view === "history" ? "history" : "open";
  const afterId = queueCursorId(params.after, view);
  const workspace = await getResidentMaintenanceWorkspace(view, afterId);
  const open = workspace.summary.open;
  const filters = [{ value: "open", label: copy.open }, { value: "history", label: copy.history }];
  const newRequest = portalHref("/maintenance/new", locale);
  const firstPage = { pathname: "/maintenance", query: locale === "es-MX" ? { view, lang: locale } : { view } };

  return (
    <LivingShell locale={locale} maxWidth="max-w-5xl">
      <div lang={locale} className="space-y-6">
        <PageHeader
          title={copy.title}
          description={open ? copy.openSummary(open) : copy.introduction}
          actions={
            <Button asChild>
              <Link href={newRequest}>
                <Plus aria-hidden="true" className="h-4 w-4" />
                {copy.report}
              </Link>
            </Button>
          }
        />

        {workspace.mode === "setup" ? (
          <Alert variant="info">
            <ShieldCheck aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.listPreview}</AlertDescription>
          </Alert>
        ) : null}
        {workspace.mode === "error" ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.unavailableList}</AlertTitle>
            <AlertDescription>{copy.tryFromFirstPage} <Link className="font-semibold underline" href={firstPage}>{copy.firstPage}</Link>. {copy.requestReference} {workspace.requestId}.</AlertDescription>
          </Alert>
        ) : null}

        <QueueFilters path="/maintenance" view={view} filters={filters} locale={locale} />

        {workspace.items.length ? (
          <section aria-label={copy.register} className="overflow-hidden rounded-[1.05rem] border bg-card">
            <div className="divide-y">
              {workspace.items.map((item) => (
                <Link
                  key={item.maintenanceRequestId}
                  href={portalHref(`/maintenance/${item.maintenanceRequestId}`, locale)}
                  className="group grid gap-4 px-5 py-5 transition-colors hover:bg-[var(--brand-subtle)] sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:px-6"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant={item.residentVisibleStatus === "completed" ? "success" : ["closed", "canceled"].includes(item.residentVisibleStatus) ? "neutral" : "info"}>
                        {statusLabel[item.residentVisibleStatus] ?? item.residentVisibleStatus}
                      </Badge>
                      <span className="font-mono text-xs text-muted-foreground">{item.publicReference}</span>
                    </div>
                    <h2 className="mt-3 text-base font-semibold tracking-[-0.015em] group-hover:text-primary">{item.title}</h2>
                    <p className="mt-1 text-sm text-muted-foreground">{item.propertyName} · {copy.unit} {item.unitCode} · {maintenanceCategoryLabel(item.category, locale)}</p>
                    <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1"><Clock3 aria-hidden="true" className="h-3.5 w-3.5" />{new Date(item.createdAt).toLocaleDateString(locale === "es-MX" ? locale : undefined)}</span>
                      <span className="inline-flex items-center gap-1"><Camera aria-hidden="true" className="h-3.5 w-3.5" />{copy.photoCount(item.evidenceCount)}</span>
                    </div>
                  </div>
                  <ArrowRight aria-hidden="true" className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                </Link>
              ))}
            </div>
          </section>
        ) : workspace.mode !== "error" ? (
          <div className="overflow-hidden rounded-[1.05rem] border bg-card">
            <EmptyState
              icon={Wrench}
              title={view === "history" ? copy.noHistory : copy.noOpen}
              action={<Button asChild><Link href={newRequest}>{copy.report}</Link></Button>}
            />
          </div>
        ) : null}
        <QueuePagination path="/maintenance" view={view} afterId={afterId} nextId={workspace.nextId} locale={locale} />
      </div>
    </LivingShell>
  );
}
