import Link from "next/link";
import { AgreementList } from "@/components/agreements/agreement-pages";
import { LivingShell } from "@/components/living/living-shell";
import { Button } from "@/components/ui/button";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Agreements", "Acuerdos");

export const dynamic = "force-dynamic";

export default async function ParticipantAgreementsPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[]; lang?: string | string[] }>;
}) {
  const { after, lang } = await searchParams;
  const locale = authEntryLocale(lang);
  const afterId = queueRecordId(after);
  return <LivingShell locale={locale}>
    <div className="mx-auto max-w-4xl space-y-4">
      <Button asChild variant="ghost" size="sm"><Link lang={locale} href={portalHref("/documents", locale)}>
        {locale === "es-MX" ? "Volver a documentos" : "Back to documents"}
      </Link></Button>
      <AgreementList surface="participant" afterId={afterId} invalidCursor={after !== undefined && afterId === null} locale={locale} />
    </div>
  </LivingShell>;
}
