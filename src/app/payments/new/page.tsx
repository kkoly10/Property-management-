import Link from "next/link";
import { ArrowLeft, CircleAlert, Clock3, RotateCcw, ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { LivingShell } from "@/components/living/living-shell";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getResidentPaymentRetryContext, getResidentPaymentSessionOptions } from "@/lib/data/finance";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { portalHref } from "@/lib/portal-href";
import { livingPaymentCopy } from "./payment-copy";
import { ResidentPaymentForm } from "./resident-payment-form";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Pay rent", "Pagar renta");

export const dynamic = "force-dynamic";

export default async function NewResidentPaymentPage({
  searchParams,
}: {
  searchParams: Promise<{ payment?: string | string[]; retry?: string | string[]; lang?: string | string[] }>;
}) {
  const { payment, retry, lang } = await searchParams;
  const retryPaymentId = typeof retry === "string" ? retry : undefined;
  const locale = authEntryLocale(lang);
  const copy = livingPaymentCopy[locale];
  const otherLocale = locale === "es-MX" ? "en-US" : "es-MX";
  const languageQuery = new URLSearchParams();
  if (payment === "returned" || payment === "canceled") languageQuery.set("payment", payment);
  const exactRetry = queueRecordId(retry);
  if (exactRetry) languageQuery.set("retry", exactRetry);
  if (otherLocale === "es-MX") languageQuery.set("lang", otherLocale);
  const otherLanguageHref = `/payments/new${languageQuery.size ? `?${languageQuery}` : ""}`;
  const [workspace, retryResult] = await Promise.all([
    getResidentPaymentSessionOptions(),
    retryPaymentId
      ? getResidentPaymentRetryContext(retryPaymentId)
      : Promise.resolve({ mode: "not_found" as const, retry: undefined, requestId: undefined }),
  ]);

  return (
    <LivingShell maxWidth="max-w-3xl" locale={locale}>
      <div lang={locale} className="space-y-6">
        <PageHeader
          context={
            <Link href={portalHref("/home", locale)} className="inline-flex items-center gap-1.5 hover:text-foreground">
              <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" />
              {copy.home}
            </Link>
          }
          title={copy.title}
          description={copy.intro}
          actions={<Link href={otherLanguageHref} lang={otherLocale} hrefLang={otherLocale} className="text-sm font-semibold text-primary underline">
            {otherLocale === "es-MX" ? "Español (México)" : "English"}
          </Link>}
        />

        {payment === "returned" ? (
          <Alert variant="info">
            <Clock3 aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.returned}</AlertTitle>
            <AlertDescription>{copy.returnedDetail}</AlertDescription>
          </Alert>
        ) : null}
        {payment === "canceled" ? (
          <Alert variant="warning">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.canceled}</AlertTitle>
            <AlertDescription>{copy.canceledDetail}</AlertDescription>
          </Alert>
        ) : null}
        {retryResult.retry ? (
          <Alert variant="warning">
            <RotateCcw aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.retry(retryResult.retry.publicReference)}</AlertTitle>
            <AlertDescription>{copy.retryDetail}</AlertDescription>
          </Alert>
        ) : null}
        {retryPaymentId && retryResult.mode === "not_found" ? (
          <Alert variant="warning">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.retryUnavailable}</AlertTitle>
            <AlertDescription>{copy.retryUnavailableDetail}</AlertDescription>
          </Alert>
        ) : null}
        {retryPaymentId && retryResult.mode === "error" ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.retryError}</AlertTitle>
            <AlertDescription>{copy.refresh}{retryResult.requestId ? ` ${copy.request(retryResult.requestId)}` : null}</AlertDescription>
          </Alert>
        ) : null}
        {workspace.mode === "setup" ? (
          <Alert variant="info">
            <ShieldCheck aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.preview}</AlertTitle>
            <AlertDescription>{copy.previewDetail}</AlertDescription>
          </Alert>
        ) : null}
        {workspace.mode === "error" ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" className="h-5 w-5" />
            <AlertTitle>{copy.optionsError}</AlertTitle>
            <AlertDescription>{copy.refresh}{workspace.requestId ? ` ${copy.request(workspace.requestId)}` : null}</AlertDescription>
          </Alert>
        ) : null}

        {workspace.mode !== "error" ? <ResidentPaymentForm
          options={workspace.options}
          retry={retryResult.retry}
          disabled={workspace.mode !== "ready"}
          locale={locale}
        /> : null}
      </div>
    </LivingShell>
  );
}
