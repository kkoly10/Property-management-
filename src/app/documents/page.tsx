import Link from "next/link";
import { RecipientDeliveryRegisterNavigation } from "./recipient-delivery-register-navigation";
import { BadgeCheck, CircleAlert, Download, FileText, PenLine, ShieldCheck } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { LivingShell } from "@/components/living/living-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { participantAgreementPath } from "@/lib/auth/participant-agreement-path";
import { getRecipientDocumentDeliveries } from "@/lib/data/documents";
import { DocumentAcknowledgeForm } from "./document-acknowledge-form";
import { residentDocumentsCopy, residentDocumentType } from "./resident-documents-copy";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Documents", "Documentos");

export const dynamic = "force-dynamic";

const documentsPath = "/documents";

export default async function ResidentDocumentsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { after, delivery, lang } = await searchParams;
  const locale = authEntryLocale(lang);
  const copy = residentDocumentsCopy[locale];
  const localeQuery = locale === "es-MX" ? { lang: locale } : {};
  const deliveries = await getRecipientDocumentDeliveries("resident_person", { after, delivery });
  const { total } = deliveries;

  return (
    <LivingShell maxWidth="max-w-5xl" locale={locale}>
      <div lang={locale} className="space-y-6">
        <PageHeader
          title={copy.title}
          description={copy.description}
          meta={total === null ? undefined : copy.total(total)}
        />

        <Button asChild variant="outline"><Link href={participantAgreementPath(locale)}>{copy.agreements}</Link></Button>

        {deliveries.mode === "setup" ? (
          <Alert variant="info">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.previewDescription}</AlertDescription>
          </Alert>
        ) : null}
        {deliveries.mode === "error" ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.unavailable}</AlertTitle>
            <AlertDescription>{copy.retry}{deliveries.requestId ? ` ${copy.request(deliveries.requestId)}` : null}</AlertDescription>
          </Alert>
        ) : null}

        {deliveries.items.length ? (
          <section aria-label={copy.delivered} className="overflow-hidden rounded-[1.05rem] border bg-card">
            <div className="divide-y">
              {deliveries.items.map((item) => {
                const signed = Boolean(item.signature);
                const acknowledged = item.acknowledgements.some((ack) => ack.type === "received" || ack.type === "accepted");

                return (
                  <article key={item.deliveryId} className="grid gap-4 px-5 py-5 sm:grid-cols-[28px_minmax(0,1fr)_auto] sm:items-start sm:px-6">
                    <FileText aria-hidden="true" className="mt-0.5 h-5 w-5 text-primary" />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="truncate font-semibold tracking-[-0.01em]">
                          {deliveries.mode === "ready" && !deliveries.isExact ? (
                            <Link className="hover:underline" href={{ pathname: documentsPath, query: { delivery: item.deliveryId, ...localeQuery } }}>
                              {item.title}
                            </Link>
                          ) : item.title}
                        </h2>
                        {/* Confirming receipt is not signing: a document that asks for a signature
                            keeps saying so until it is actually signed. */}
                        {signed ? (
                          <Badge variant="success" className="gap-1"><PenLine aria-hidden="true" className="h-3.5 w-3.5" />{copy.signed}</Badge>
                        ) : item.signatureRequested ? (
                          <>
                            <Badge variant="warning">{item.signable ? copy.signatureRequested : copy.signingUnavailable}</Badge>
                            {acknowledged ? <Badge variant="neutral" className="gap-1"><ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />{copy.acknowledged}</Badge> : null}
                          </>
                        ) : acknowledged ? (
                          <Badge variant="success" className="gap-1"><ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />{copy.acknowledged}</Badge>
                        ) : (
                          <Badge variant="warning">{copy.awaitingResponse}</Badge>
                        )}
                      </div>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {residentDocumentType(item.documentType, locale)}
                        {item.deliveredAt ? <> · {copy.deliveredOn} <time dateTime={item.deliveredAt}>{new Date(item.deliveredAt).toLocaleDateString(locale)}</time></> : null}
                        {item.versionNumber ? ` · v${item.versionNumber}` : ""}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 sm:max-w-[260px] sm:justify-end">
                      {item.downloadable ? (
                        <Button asChild variant="outline" size="sm">
                          <Link href={`/api/v1/document-deliveries/${item.deliveryId}/download`}>
                            <Download aria-hidden="true" className="h-4 w-4" />
                            {copy.download}
                          </Link>
                        </Button>
                      ) : null}

                      {signed ? (
                        <Button asChild size="sm" variant="secondary">
                          <Link href={`/documents/${item.deliveryId}/certificate`}>
                            <BadgeCheck aria-hidden="true" className="h-4 w-4" />
                            {copy.certificate}
                          </Link>
                        </Button>
                      ) : (
                        <>
                          {item.signable ? <Button asChild size="sm">
                            <Link href={`/documents/${item.deliveryId}/sign`}>
                              <PenLine aria-hidden="true" className="h-4 w-4" />
                              {copy.sign}
                            </Link>
                          </Button> : null}
                          <DocumentAcknowledgeForm
                            deliveryId={item.deliveryId}
                            organizationId={item.organizationId}
                            evidenceHash={item.sha256Hex}
                            acknowledged={acknowledged}
                            disabled={deliveries.mode !== "ready"}
                            locale={locale}
                          />
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ) : deliveries.mode !== "error" && !deliveries.isExact && !deliveries.invalidCursor ? (
          <div className="overflow-hidden rounded-[1.05rem] border bg-card">
            <EmptyState
              icon={FileText}
              title={copy.empty}
              description={copy.emptyDescription}
            />
          </div>
        ) : null}
        <RecipientDeliveryRegisterNavigation path={documentsPath} relationshipType="resident_person" deliveries={deliveries} locale={locale} />
      </div>
    </LivingShell>
  );
}
