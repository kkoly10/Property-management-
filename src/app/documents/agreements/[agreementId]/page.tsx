import { AgreementDetail } from "@/components/agreements/agreement-pages";
import { LivingShell } from "@/components/living/living-shell";
import { authEntryLocale } from "@/lib/auth/entry-locale";

export const dynamic = "force-dynamic";

export default async function ParticipantAgreementPage({ params, searchParams }: {
  params: Promise<{ agreementId: string }>; searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [{ agreementId }, { lang }] = await Promise.all([params, searchParams]);
  return <LivingShell><AgreementDetail agreementId={agreementId} surface="participant" locale={authEntryLocale(lang)} /></LivingShell>;
}
