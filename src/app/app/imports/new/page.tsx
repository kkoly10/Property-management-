import Link from "next/link";
import { ArrowLeft, CircleAlert, FileCheck2 } from "lucide-react";
import { CreateImportForm } from "../create-import-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getImportCenterState } from "@/lib/data/imports";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { IMPORT_COPY } from "../import-copy";

export const dynamic = "force-dynamic";

export default async function NewImportPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const [params, organizationId] = await Promise.all([searchParams, getActiveOrganizationId()]);
  const locale = authEntryLocale(params.lang);
  const copy = IMPORT_COPY[locale];
  const center = await getImportCenterState(organizationId);
  return (
    <div lang={locale} className="mx-auto max-w-3xl space-y-6">
      <Button asChild variant="ghost" size="sm"><Link href="/app/imports"><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.center}</Link></Button>
      <div>
        <p className="text-sm font-semibold text-primary">{copy.migration}</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">{copy.startTitle}</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">{copy.startDescription}</p>
      </div>
      {center.mode === "setup" ? <Alert variant="info"><CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.preview}</AlertTitle><AlertDescription>{copy.previewDescription}</AlertDescription></Alert> : null}
      {center.mode === "error" ? <Alert variant="destructive"><CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.unavailable}</AlertTitle><AlertDescription>{copy.unavailableHelp}</AlertDescription></Alert> : null}
      {center.mode === "ready" && !center.sourceDocuments.length ? <Alert variant="warning">
        <FileCheck2 aria-hidden="true" className="h-5 w-5" /><AlertTitle>{copy.noSource}</AlertTitle>
        <AlertDescription><Link href="/app/documents" className="font-semibold underline">{copy.upload}</Link>{copy.afterUpload}</AlertDescription>
      </Alert> : null}
      <Card>
        <CardHeader><CardTitle>{copy.source}</CardTitle><CardDescription>{copy.sourceDescription}</CardDescription></CardHeader>
        <CardContent><CreateImportForm organizationId={center.organizationId} sources={center.sourceDocuments} disabled={center.mode !== "ready" || !center.organizationId} locale={locale} /></CardContent>
      </Card>
    </div>
  );
}
