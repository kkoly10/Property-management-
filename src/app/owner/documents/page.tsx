import Link from "next/link";
import { RecipientDeliveryRegisterNavigation } from "@/app/documents/recipient-delivery-register-navigation";
import { ArrowLeft, BadgeCheck, CircleAlert, Download, FileText, PenLine, ShieldCheck } from "lucide-react";
import { DocumentAcknowledgeForm } from "@/app/documents/document-acknowledge-form";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getRecipientDocumentDeliveries } from "@/lib/data/documents";
import { portalHref } from "@/lib/portal-href";
import { ownerDeliveryLabel, ownerDocumentCopy } from "./document-copy";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Documents", "Documentos");

export const dynamic = "force-dynamic";

const documentsPath = "/owner/documents";

export default async function OwnerDocumentsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { lang, delivery, after } = await searchParams;
  const locale = authEntryLocale(lang);
  const spanish = locale === "es-MX";
  const copy = ownerDocumentCopy[locale];
  const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", year: "numeric" });
  const deliveries = await getRecipientDocumentDeliveries("owner_entity", { delivery, after });
  const { total } = deliveries;

  return (
    <OwnerShell chromeTitle={copy.chromeTitle} chromeDescription={copy.chromeDescription} chromeLocale={locale}>
      <div lang={locale} className="space-y-7">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href={portalHref("/owner", locale)}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.overview}</Link>
        </Button>

        <PageHeader
          context={copy.context}
          title={copy.title}
          description={copy.description}
          meta={total === null ? undefined : copy.count(total)}
        />

        {deliveries.mode === "setup" ? (
          <Alert variant="info">
            <ShieldCheck aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.previewDetail}</AlertDescription>
          </Alert>
        ) : null}

        {deliveries.mode === "error" ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.unavailable}</AlertTitle>
            <AlertDescription>{copy.refresh}{deliveries.requestId ? ` ${copy.request(deliveries.requestId)}` : null}</AlertDescription>
          </Alert>
        ) : null}

        {deliveries.items.length ? (
          <section aria-label={copy.register} className="overflow-hidden border-y bg-card sm:rounded-xl sm:border">
            <div className="hidden grid-cols-[minmax(0,1.2fr)_minmax(150px,.55fr)_minmax(170px,.65fr)_auto] gap-4 border-b bg-[var(--surface-subtle)]/70 px-6 py-3 text-xs font-medium text-muted-foreground lg:grid">
              <span>{copy.document}</span>
              <span>{copy.delivery}</span>
              <span>{copy.record}</span>
              <span className="text-right">{copy.actions}</span>
            </div>
            <div className="divide-y">
              {deliveries.items.map((item) => {
                const signed = Boolean(item.signature);
                const acknowledged = item.acknowledgements.some((ack) => ack.type === "received" || ack.type === "accepted");
                return (
                  <article key={item.deliveryId} className="grid gap-5 px-5 py-5 sm:px-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(150px,.55fr)_minmax(170px,.65fr)_auto] lg:items-start lg:gap-4">
                    <div className="min-w-0">
                      <div className="flex items-start gap-3">
                        <FileText aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                        <div className="min-w-0">
                          <h2 className="font-semibold tracking-[-0.01em]">
                            {deliveries.mode === "ready" && !deliveries.isExact ? (
                              <Link className="hover:underline" href={{ pathname: documentsPath,
                                query: { delivery: item.deliveryId, ...(spanish && { lang: locale }) } }}>
                                {item.title}
                              </Link>
                            ) : item.title}
                          </h2>
                          <p className="mt-1 text-xs text-muted-foreground">{ownerDeliveryLabel(item.documentType, locale)}{item.versionNumber ? ` · ${copy.version(item.versionNumber)}` : ""}</p>
                        </div>
                      </div>
                    </div>

                    <div>
                      <p className="text-xs text-muted-foreground lg:hidden">{copy.delivery}</p>
                      <p className="mt-1 text-sm font-medium lg:mt-0">{item.deliveredAt ? date.format(new Date(item.deliveredAt)) : copy.deliveryPending}</p>
                      <p className="mt-1 text-xs text-muted-foreground">{ownerDeliveryLabel(item.status, locale)}</p>
                    </div>

                    <div>
                      <p className="mb-2 text-xs text-muted-foreground lg:hidden">{copy.record}</p>
                      {/* Confirming receipt is not signing: a document that asks for a signature keeps
                          saying so until it is actually signed. */}
                      {signed ? (
                        <Badge variant="success"><PenLine aria-hidden="true" className="h-3.5 w-3.5" />{copy.signed}</Badge>
                      ) : item.signatureRequested ? (
                        <span className="flex flex-wrap gap-2">
                          <Badge variant="warning">{item.signable ? copy.signatureRequested : copy.signingUnavailable}</Badge>
                          {acknowledged ? <Badge variant="neutral"><ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />{copy.acknowledged}</Badge> : null}
                        </span>
                      ) : acknowledged ? (
                        <Badge variant="success"><ShieldCheck aria-hidden="true" className="h-3.5 w-3.5" />{copy.acknowledged}</Badge>
                      ) : <Badge variant="warning">{copy.awaitingResponse}</Badge>}
                    </div>

                    <div className="grid gap-2 sm:flex sm:flex-wrap lg:max-w-[210px] lg:justify-end">
                      {item.downloadable ? (
                        <Button asChild variant="outline" size="sm" className="w-full sm:w-auto">
                          <Link href={`/api/v1/document-deliveries/${item.deliveryId}/download`}><Download aria-hidden="true" className="h-4 w-4" />{copy.download}</Link>
                        </Button>
                      ) : null}
                      {signed ? (
                        <Button asChild size="sm" variant="secondary" className="w-full sm:w-auto">
                          <Link href={`/documents/${item.deliveryId}/certificate?from=owner`}><BadgeCheck aria-hidden="true" className="h-4 w-4" />{copy.certificate}</Link>
                        </Button>
                      ) : (
                        <>
                          {item.signable ? <Button asChild size="sm" className="w-full sm:w-auto">
                            <Link href={`/documents/${item.deliveryId}/sign?from=owner`}><PenLine aria-hidden="true" className="h-4 w-4" />{copy.sign}</Link>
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
          <div className="border-y bg-card sm:rounded-xl sm:border">
            <EmptyState icon={FileText} title={copy.empty} description={copy.emptyDetail} className="py-14" />
          </div>
        ) : null}
        <RecipientDeliveryRegisterNavigation path={documentsPath} relationshipType="owner_entity" deliveries={deliveries} locale={locale} />
      </div>
    </OwnerShell>
  );
}
