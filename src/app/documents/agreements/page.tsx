import { AgreementList } from "@/components/agreements/agreement-pages";
import { LivingShell } from "@/components/living/living-shell";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { authEntryLocale } from "@/lib/auth/entry-locale";

export const dynamic = "force-dynamic";

export default async function ParticipantAgreementsPage({ searchParams }: {
  searchParams: Promise<{ after?: string | string[]; lang?: string | string[] }>;
}) {
  const { after, lang } = await searchParams;
  const afterId = queueRecordId(after);
  return <LivingShell><AgreementList surface="participant" afterId={afterId} invalidCursor={after !== undefined && afterId === null}
    locale={authEntryLocale(lang)} /></LivingShell>;
}
