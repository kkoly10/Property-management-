import Link from "next/link";
import { CircleAlert, Download, FileCheck2, FileClock, FileText, ShieldCheck } from "lucide-react";
import { QueueFilters, QueuePagination } from "@/components/crecy/queue-navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { documentRegisterViews, getDocumentCenterState, type DocumentCenterItem } from "@/lib/data/documents";
import { queueCursorId, queueRecordId } from "@/lib/data/queue-cursor";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { DocumentDeliverForm } from "./document-deliver-form";
import { DocumentScanRetryForm } from "./document-scan-retry-form";
import { DocumentUploadForm } from "./document-upload-form";
import type { Metadata } from "next";
import { safeRedirectPath } from "@/lib/auth/redirect";

export const dynamic = "force-dynamic";

const documentsPath = "/app/documents";
const statusLabels: Record<DocumentCenterItem["uploadStatus"], string> = {
  clean: "Clean", quarantined: "Scan pending", scanning: "Scanning", rejected: "Rejected", deleted: "Unavailable",
};

function scanFailureMessage(reasonCode: string | null) {
  if (reasonCode === "SCANNER_TIMEOUT") return "The scanner timed out. This file remains quarantined.";
  if (reasonCode === "SCANNER_UNREACHABLE") return "The scanner could not be reached. This file remains quarantined.";
  return "The scan could not finish. This file remains quarantined.";
}

function formatBytes(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const metadata: Metadata = { title: "Documents" };

/** Upload types other pages may preselect, and the label for the link back to them. */
const uploadShortcuts = new Map([
  ["rental_agreement_source", "Back to lease signing"],
  ["signed_lease", "Back to tenancy setup"],
  ["payment_evidence", "Back to recording the payment"],
]);

export default async function DocumentsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [organizationId, query] = await Promise.all([getActiveOrganizationId(), searchParams]);
  const view = documentRegisterViews.find((option) => option === query.view) ?? "all";
  const afterId = queueCursorId(query.after, view);
  const documentId = queueRecordId(query.documentId);
  const invalidCursor = Boolean(query.after && (!afterId || query.documentId));
  const invalidDocument = Boolean(query.documentId && !documentId);
  // Another page can send the operator here to upload one file: preselect it and offer the way back.
  const uploadType = typeof query.upload === "string" && uploadShortcuts.has(query.upload) ? query.upload : undefined;
  const uploadPropertyId = queueRecordId(query.propertyId) ?? undefined;
  const returnPath = typeof query.returnTo === "string" ? safeRedirectPath(query.returnTo, "") : "";
  const uploadReturn = uploadType && returnPath.startsWith("/app/") ? { href: returnPath, label: uploadShortcuts.get(uploadType)! } : undefined;
  const center = await getDocumentCenterState(organizationId, documentId ? "all" : view,
    invalidCursor ? null : afterId, invalidCursor ? null : documentId);
  const summary = center.summary;
  const firstPage = { pathname: documentsPath, query: { view } };
  const filters = [
    { value: "all", label: `All (${summary.stored})` },
    { value: "clean", label: `Clean (${summary.clean})` },
    { value: "pending", label: `Awaiting scan (${summary.pending})` },
    { value: "rejected", label: `Rejected (${summary.rejected})` },
  ];
  const metrics = [
    { count: summary.stored, label: "Stored records", Icon: FileText, style: "bg-secondary text-secondary-foreground" },
    { count: summary.clean, label: "Scanned clean", Icon: FileCheck2, style: "bg-accent text-accent-foreground" },
    { count: summary.pending, label: "In quarantine", Icon: FileClock, style: "bg-[#fffaeb] text-warning" },
  ];
  const hasCursorError = invalidCursor || center.invalidCursor;
  const exactRecord = Boolean(query.documentId);

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <div>
        <p className="text-sm font-semibold text-primary">Records</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">Documents</h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">Upload operator-controlled files through a private, checksummed quarantine before they enter an active workflow.</p>
      </div>
      {center.mode === "setup" ? <Alert variant="info">
        <CircleAlert className="h-5 w-5" />
        <AlertTitle>Document center preview</AlertTitle>
        <AlertDescription>Connect Supabase and apply the document-ingestion migration to enable private uploads.</AlertDescription>
      </Alert> : null}
      {center.mode === "error" ? <Alert variant="destructive">
        <CircleAlert className="h-5 w-5" />
        <AlertTitle>Documents unavailable</AlertTitle>
        <AlertDescription>{center.requestId ? `Refresh and try again. Request ${center.requestId}.` : "Select a workspace to read or upload documents."}</AlertDescription>
      </Alert> : null}
      {center.mode !== "error" ? <div className="grid gap-4 sm:grid-cols-3">
        {metrics.map(({ count, label, Icon, style }) => <Card key={label}>
          <CardContent className="flex items-center gap-4 p-5">
            <span className={`flex h-10 w-10 items-center justify-center rounded-lg ${style}`}><Icon aria-hidden="true" className="h-5 w-5" /></span>
            <div><p className="font-mono text-2xl font-semibold">{count}</p><p className="text-sm text-muted-foreground">{label}</p></div>
          </CardContent>
        </Card>)}
      </div> : null}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card className="overflow-hidden">
          <CardHeader>
            <CardTitle>Document register</CardTitle>
            <CardDescription>Downloads stay unavailable until the current version passes malware scanning.</CardDescription>
            {center.mode !== "error" && (exactRecord
              ? <Button asChild variant="outline" size="sm" className="w-fit"><Link href={firstPage}>Back to document register</Link></Button>
              : <QueueFilters path={documentsPath} view={view} filters={filters} />)}
          </CardHeader>
          {center.mode === "error" ? null : hasCursorError ? <CardContent>
            <Alert variant="info">
              <AlertTitle>Document page unavailable</AlertTitle>
              <AlertDescription><Link className="font-semibold underline" href={firstPage}>Return to the first page</Link> to see the current register.</AlertDescription>
            </Alert>
          </CardContent> : !invalidDocument && center.documents.length ? <>
            <ul className="divide-y border-t" aria-label="Documents">
              {center.documents.map((document) => {
                const scanFailure = document.uploadStatus === "quarantined" ? document.scanFailure : null;
                const retryJobId = exactRecord && documentId === document.id && document.canManage ? scanFailure?.retryJobId : null;
                return <li key={document.id} className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                    <FileText aria-hidden="true" className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {center.mode === "ready" && !exactRecord
                        ? <Link className="break-words font-semibold underline-offset-4 hover:underline" href={{ pathname: documentsPath, query: { view, documentId: document.id } }}>{document.title}</Link>
                        : <p className="break-words font-semibold">{document.title}</p>}
                      <Badge variant={document.uploadStatus === "clean" ? "success" : scanFailure || document.uploadStatus === "rejected" ? "warning" : "info"}>
                        {scanFailure ? "Scan failed" : statusLabels[document.uploadStatus]}
                      </Badge>
                    </div>
                    <p className="mt-1 break-words text-sm text-muted-foreground">{document.propertyName ?? "Organization-wide"} · v{document.versionNumber} · {document.originalFilename} · {formatBytes(document.sizeBytes)}</p>
                    <p className="mt-2 text-xs font-medium text-warning">Operator supplied — legal sufficiency not verified by Crecy.</p>
                    {exactRecord && scanFailure ? <p className="mt-2 text-sm text-muted-foreground">{scanFailureMessage(scanFailure.reasonCode)}</p> : null}
                  </div>
                  <div className="flex shrink-0 flex-col items-stretch gap-2 sm:items-end">
                    {center.mode === "ready" && document.uploadStatus === "clean" && <Button asChild variant="outline" size="sm">
                      <a href={`/api/v1/documents/${document.id}/download?versionId=${encodeURIComponent(document.versionId)}`}><Download aria-hidden="true" className="h-4 w-4" />Download</a>
                    </Button>}
                    {document.uploadStatus === "clean" && document.canManage && <DocumentDeliverForm organizationId={center.organizationId ?? ""}
                      documentId={center.mode === "ready" ? document.id : undefined} documentVersionId={document.versionId}
                      documentTitle={document.title} recipients={center.recipients} disabled={center.mode !== "ready"} />}
                    {!scanFailure && ["quarantined", "scanning"].includes(document.uploadStatus) && <Button variant="outline" size="sm" disabled>
                      <ShieldCheck aria-hidden="true" className="h-4 w-4" />Await scan
                    </Button>}
                    {center.mode === "ready" && center.organizationId && retryJobId ? (
                      <DocumentScanRetryForm key={document.versionId} organizationId={center.organizationId} documentVersionId={document.versionId} jobId={retryJobId} />
                    ) : null}
                    {center.mode === "ready" && document.canManage && <Button asChild variant="outline" size="sm">
                      <Link aria-label={`Delivery history for ${document.title}`} href={`${documentsPath}/${document.id}/deliveries`}>Delivery history</Link>
                    </Button>}
                  </div>
                </li>;
              })}
            </ul>
            {!exactRecord && <QueuePagination path={documentsPath} view={view} afterId={afterId} nextId={center.nextId} />}
          </> : <CardContent className="border-t py-14 text-center">
            <FileText aria-hidden="true" className="mx-auto h-8 w-8 text-muted-foreground" />
            <h2 className="mt-4 font-semibold">{exactRecord ? "Document unavailable" : view === "all" ? "No documents yet" : "No documents match this view"}</h2>
            {!exactRecord && afterId ? <Link className="mt-2 inline-block text-sm font-medium text-primary underline" href={firstPage}>Return to the first page</Link>
              : !exactRecord && view === "all" ? <p className="mt-2 text-sm text-muted-foreground">Your verified upload register will appear here.</p> : null}
          </CardContent>}
        </Card>
        <Card id="upload" aria-label="Upload document" className="order-first h-fit scroll-mt-20 xl:order-none">
          <CardHeader><CardTitle>Upload document</CardTitle><CardDescription>Files are private and immutable after finalization.</CardDescription></CardHeader>
          <CardContent><DocumentUploadForm organizationId={center.organizationId} properties={center.properties} disabled={center.mode !== "ready" || !center.organizationId} showRegisterLink
            initialDocumentType={uploadType} initialPropertyId={uploadPropertyId} returnTo={uploadReturn} /></CardContent>
        </Card>
      </div>
    </div>
  );
}
