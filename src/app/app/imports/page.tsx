import Link from "next/link";
import { ArrowRight, CircleAlert, FileCheck2, FileWarning, Plus, Upload } from "lucide-react";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getImportCenterState, importRegisterViews } from "@/lib/data/imports";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { portalHref } from "@/lib/portal-href";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Imports", "Importaciones");

export const dynamic = "force-dynamic";

const importsPath = "/app/imports";

function badgeVariant(status: string): "success" | "warning" | "info" | "neutral" {
  if (status === "completed") return "success";
  if (status === "failed") return "warning";
  if (status === "ready") return "info";
  return "neutral";
}

export default async function ImportsPage({ searchParams }: {
  searchParams: Promise<{ view?: string | string[]; after?: string | string[]; lang?: string | string[] }>;
}) {
  const [organizationId, query] = await Promise.all([getActiveOrganizationId(), searchParams]);
  const locale = authEntryLocale(query.lang);
  const view = importRegisterViews.find((candidate) => candidate === query.view) ?? "all";
  const afterId = queueCursorId(query.after, view);
  const center = await getImportCenterState(organizationId, view, afterId);
  const invalidCursor = center.invalidCursor || (query.after !== undefined && !afterId);
  const firstPage = { pathname: importsPath, query: { view, ...(locale === "es-MX" ? { lang: locale } : {}) } };
  const startImport = portalHref(`${importsPath}/new`, locale);
  const summary = center.summary;
  const metrics = [
    { count: summary.total, label: "Import jobs", Icon: Upload, style: "bg-secondary text-secondary-foreground" },
    { count: summary.completed, label: "Completed", Icon: FileCheck2, style: "bg-accent text-accent-foreground" },
    { count: summary.attention, label: "Needs attention", Icon: FileWarning, style: "bg-[#fffaeb] text-warning" },
  ];
  const filters = [
    { value: "all", label: `All (${summary.total})` },
    { value: "completed", label: `Completed (${summary.completed})` },
    { value: "attention", label: `Needs attention (${summary.attention})` },
  ];

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-primary">Portfolio migration</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">Import center</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">Stage spreadsheet data, resolve row errors, and commit the batch.</p>
        </div>
        <Button asChild><Link href={startImport}><Plus aria-hidden="true" className="h-4 w-4" />New import</Link></Button>
      </div>
      {center.mode === "setup" ? <Alert variant="info">
        <CircleAlert aria-hidden="true" className="h-5 w-5" />
        <AlertTitle>Import center preview</AlertTitle>
        <AlertDescription>Connect Supabase and apply the portfolio-import migration to load live jobs.</AlertDescription>
      </Alert> : null}
      {center.mode === "error" ? <Alert variant="destructive">
        <CircleAlert aria-hidden="true" className="h-5 w-5" />
        <AlertTitle>Imports unavailable</AlertTitle>
        <AlertDescription>{center.requestId ? `Refresh and try again. Request ${center.requestId}.` : "Select a workspace to view its imports."}</AlertDescription>
      </Alert> : <>
        <div className="grid gap-4 sm:grid-cols-3">
          {metrics.map(({ count, label, Icon, style }) => <Card key={label}>
            <CardContent className="flex items-center gap-4 p-5">
              <span className={`flex h-10 w-10 items-center justify-center rounded-lg ${style}`}><Icon aria-hidden="true" className="h-5 w-5" /></span>
              <div><p className="font-mono text-2xl font-semibold">{count}</p><p className="text-sm text-muted-foreground">{label}</p></div>
            </CardContent>
          </Card>)}
        </div>
        <QueueFilters path={importsPath} view={view} filters={filters} locale={locale} />
        {invalidCursor ? <Alert variant="info">
          <CircleAlert aria-hidden="true" className="h-5 w-5" />
          <AlertTitle>Import page unavailable</AlertTitle>
          <AlertDescription><Link href={firstPage} className="font-semibold underline">Return to the first page</Link> to see the current import register.</AlertDescription>
        </Alert> : center.items.length ? <Card className="overflow-hidden">
          <ul aria-label="Import jobs" className="divide-y">
            {center.items.map((job) => <li key={job.id}>
              <Link href={portalHref(`${importsPath}/${job.id}`, locale)} className="flex flex-col gap-4 p-5 transition-colors hover:bg-muted/40 sm:flex-row sm:items-center">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-secondary-foreground"><Upload aria-hidden="true" className="h-5 w-5" /></span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2"><span className="break-words font-semibold">{job.sourceTitle}</span><Badge variant={badgeVariant(job.status)}>{job.status}</Badge></span>
                  <span className="mt-1 block text-sm text-muted-foreground">{job.totals.rows} rows · {job.totals.creates} creates · {job.totals.errors} errors</span>
                </span>
                <ArrowRight aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
              </Link>
            </li>)}
          </ul>
          <QueuePagination path={importsPath} view={view} afterId={afterId} nextId={center.nextId} locale={locale} />
        </Card> : <Card>
          <CardContent className="py-16 text-center">
            <Upload aria-hidden="true" className="mx-auto h-8 w-8 text-muted-foreground" />
            <h2 className="mt-4 font-semibold">{view === "all" && !afterId ? "No imports yet" : "No imports on this page"}</h2>
            {afterId ? <Link href={firstPage} className="mt-2 inline-block text-sm font-medium text-primary underline">Return to the first page</Link>
              : view === "all" ? <><p className="mt-2 text-sm text-muted-foreground">Start with a scanned portfolio spreadsheet.</p><Button asChild className="mt-6"><Link href={startImport}>Start import</Link></Button></> : null}
          </CardContent>
        </Card>}
      </>}
    </div>
  );
}
