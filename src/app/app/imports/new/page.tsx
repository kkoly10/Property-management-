import Link from "next/link";
import { ArrowLeft, CircleAlert } from "lucide-react";
import { DocumentUploadForm } from "../../documents/document-upload-form";
import { CreateImportForm } from "../create-import-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getImportSourcePage } from "@/lib/data/imports";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { IMPORT_COPY } from "../import-copy";
import { importStartHref } from "../import-start-href";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("New import", "Nueva importación");

export const dynamic = "force-dynamic";

export default async function NewImportPage({ searchParams }: {
  searchParams: Promise<{ lang?: string | string[]; after?: string | string[]; sourceDocumentId?: string | string[] }>;
}) {
  const [params, organizationId] = await Promise.all([searchParams, getActiveOrganizationId()]);
  const locale = authEntryLocale(params.lang);
  const copy = IMPORT_COPY[locale];
  const exactSource = params.sourceDocumentId !== undefined;
  const sourceDocumentId = queueRecordId(params.sourceDocumentId);
  const afterId = exactSource ? null : queueCursorId(params.after, "eligible");
  const page = await getImportSourcePage(organizationId, afterId, sourceDocumentId);
  const badPage = !exactSource && params.after !== undefined && (!afterId || page.invalidCursor);
  const missingSource = exactSource && (!sourceDocumentId || page.items.length === 0);
  const sources = badPage || missingSource ? [] : page.items;
  const firstPageHref = importStartHref(locale);
  return (
    <div lang={locale} className="mx-auto max-w-3xl space-y-6">
      <Button asChild variant="ghost" size="sm"><Link href="/app/imports"><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.center}</Link></Button>
      <div>
        <p className="text-sm font-semibold text-primary">{copy.migration}</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">{copy.startTitle}</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{copy.startDescription}</p>
      </div>
      {page.mode === "setup" ? <Alert variant="info"><CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.preview}</AlertTitle><AlertDescription>{copy.previewDescription}</AlertDescription></Alert> : null}
      {page.mode === "error" ? <Alert variant="destructive"><CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.unavailable}</AlertTitle><AlertDescription>{copy.unavailableHelp}</AlertDescription></Alert> : null}
      {page.mode === "ready" && (badPage || missingSource) ? <Alert variant="warning">
        <CircleAlert aria-hidden="true" className="h-5 w-5" />
        <AlertTitle>{badPage ? copy.sourcePageUnavailable : copy.selectedSourceUnavailable}</AlertTitle>
        <AlertDescription>{copy.useSourceList}</AlertDescription>
      </Alert> : null}
      {page.mode === "ready" && page.organizationId && !exactSource && params.after === undefined && !sources.length ? (
        <Card>
          <CardHeader><CardTitle>{copy.noSource}</CardTitle><CardDescription>{copy.uploadSourceHelp}</CardDescription></CardHeader>
          <CardContent className="space-y-4">
            <DocumentUploadForm key={page.organizationId} organizationId={page.organizationId} properties={[]} disabled={false} spreadsheetLocale={locale} />
            <form method="get" action="/app/imports/new">
              {locale === "es-MX" ? <input type="hidden" name="lang" value={locale} /> : null}
              <Button type="submit" variant="outline">{copy.recheckSources}</Button>
            </form>
          </CardContent>
        </Card>
      ) : null}
      <Card>
        <CardHeader><CardTitle>{copy.source}</CardTitle><CardDescription>{copy.sourceDescription}</CardDescription></CardHeader>
        <CardContent className="space-y-4">
          <CreateImportForm organizationId={page.organizationId} sources={sources} initialSourceId={sourceDocumentId}
            disabled={page.mode !== "ready" || !page.organizationId} locale={locale} />
          {page.mode === "ready" && (page.nextId || params.after !== undefined || exactSource) ? (
            <nav aria-label={copy.sourceNavigation} className="flex flex-wrap gap-2">
              {params.after !== undefined || exactSource ? <Button asChild variant="outline" size="sm"><Link href={firstPageHref}>{exactSource ? copy.browseSources : copy.newestSources}</Link></Button> : null}
              {page.nextId && !badPage && !exactSource ? <Button asChild variant="outline" size="sm"><Link href={importStartHref(locale, { afterId: page.nextId })}>{copy.olderSources}</Link></Button> : null}
            </nav>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
