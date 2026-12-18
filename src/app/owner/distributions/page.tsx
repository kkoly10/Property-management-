import Link from "next/link";
import { ReceiptText } from "lucide-react";
import { EmptyState } from "@/components/crecy/empty-state";
import { PageHeader } from "@/components/crecy/page-header";
import { QueuePagination } from "@/components/crecy/queue-navigation";
import { OwnerShell } from "@/components/owner/owner-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getOwnerPortalRemittanceHistory } from "@/lib/data/owner-remittance-history";
import { queueCursorId } from "@/lib/data/queue-cursor";
import { portalHref } from "@/lib/portal-href";
import { ownerOverviewCopy } from "../owner-overview-copy";
import { ownerStatementCopy } from "../statements/statement-copy";
import { ownerStatementHref } from "../statements/statement-paths";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Distributions", "Distribuciones");

export const dynamic = "force-dynamic";

const path = "/owner/distributions";
const view = "owner-distributions";
const distributionCopy = {
  "en-US": {
    chromeDescription: "Recorded owner distributions", description: "Review remittances your property operator recorded as paid outside Crecy.",
    pageUnavailable: "Distribution page unavailable", reset: "Start from the first page", unavailable: "Distribution history unavailable",
    preview: "Distribution preview", previewDetail: "Connect your owner account to see your recorded distributions.",
    paid: "Paid", receipt: "Receipt", reference: "External reference", linkedStatement: "View linked statement",
    unlinked: "No linked statement", amount: "Amount", emptyPage: "No recorded distributions on this page",
  },
  "es-MX": {
    chromeDescription: "Distribuciones registradas del propietario", description: "Consulta las distribuciones que tu administrador registró como pagadas fuera de Crecy.",
    pageUnavailable: "Esta página de distribuciones no está disponible", reset: "Volver a la primera página",
    unavailable: "El historial de distribuciones no está disponible",
    preview: "Vista previa de distribuciones", previewDetail: "Conecta tu cuenta de propietario para consultar las distribuciones registradas.",
    paid: "Pagado el", receipt: "Recibo", reference: "Referencia externa", linkedStatement: "Ver estado de cuenta vinculado",
    unlinked: "Sin estado de cuenta vinculado", amount: "Importe", emptyPage: "No hay distribuciones registradas en esta página",
  },
};

export default async function OwnerDistributionsPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[]; lang?: string | string[] }>;
}) {
  const { after, lang } = await searchParams;
  const locale = authEntryLocale(lang);
  const copy = distributionCopy[locale];
  const overview = ownerOverviewCopy[locale];
  const { financialRecords, refresh } = ownerStatementCopy[locale];
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" });
  const afterId = queueCursorId(after, view);
  const history = after !== undefined && !afterId
    ? { mode: "cursorUnavailable" as const }
    : await getOwnerPortalRemittanceHistory(afterId);

  return (
    <OwnerShell chromeTitle={financialRecords} chromeDescription={copy.chromeDescription} chromeLocale={locale}>
      <div lang={locale} className="mx-auto max-w-4xl space-y-6">
        <PageHeader title={overview.distributionHistory} description={copy.description} />
        {history.mode === "cursorUnavailable" ? (
          <Alert variant="info">
            <AlertTitle>{copy.pageUnavailable}</AlertTitle>
            <AlertDescription><Link href={portalHref(path, locale)} className="font-medium underline">{copy.reset}</Link></AlertDescription>
          </Alert>
        ) : history.mode === "unavailable" ? (
          <Alert variant="destructive">
            <AlertTitle>{copy.unavailable}</AlertTitle>
            <AlertDescription>{refresh}</AlertDescription>
          </Alert>
        ) : (
          <>
            {history.mode === "setup" ? <Alert variant="info">
              <AlertTitle>{copy.preview}</AlertTitle>
              <AlertDescription>{copy.previewDetail}</AlertDescription>
            </Alert> : null}
            {history.items.length ? (
              <ul aria-label={overview.distributions} className="divide-y overflow-hidden rounded-xl border bg-card">
                {history.items.map((item) => (
                  <li key={item.remittanceId} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                    <div className="min-w-0 space-y-1">
                      <p className="font-semibold">{item.propertyName ?? item.publicReference}</p>
                      <p className="text-sm text-muted-foreground">
                        {copy.paid} <time dateTime={item.paidOn}>{date.format(new Date(`${item.paidOn}T00:00:00Z`))}</time>
                      </p>
                      {item.propertyName ? <p className="break-all text-sm text-muted-foreground">{copy.receipt} {item.publicReference}</p> : null}
                      {item.externalReference ? <p className="break-all text-sm text-muted-foreground">{copy.reference} {item.externalReference}</p> : null}
                      {item.statementSnapshotId ? (
                        <Link href={ownerStatementHref(locale, item.statementSnapshotId)} className="inline-flex min-h-9 items-center text-sm font-semibold text-primary underline-offset-4 hover:underline">
                          {copy.linkedStatement}
                        </Link>
                      ) : <p className="text-xs text-muted-foreground">{copy.unlinked}</p>}
                    </div>
                    <div>
                      <p className="text-xs text-muted-foreground">{copy.amount} · {item.currencyCode}</p>
                      <p data-financial-value className="mt-1 font-mono font-medium">
                        {new Intl.NumberFormat(locale, { style: "currency", currency: item.currencyCode }).format(item.amountMinor / 100)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <EmptyState icon={ReceiptText} title={afterId ? copy.emptyPage : overview.noDistributions} />}
            <QueuePagination path={path} view={view} afterId={afterId} nextId={history.nextId} locale={locale} />
          </>
        )}
      </div>
    </OwnerShell>
  );
}
