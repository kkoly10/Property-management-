import { AgreementCertificateView } from "@/components/agreements/agreement-certificate";
import { LivingShell } from "@/components/living/living-shell";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Signing certificate", "Certificado de firma");

export const dynamic = "force-dynamic";

export default async function ParticipantAgreementCertificatePage({ params, searchParams }: {
  params: Promise<{ agreementId: string }>; searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [{ agreementId }, { lang }] = await Promise.all([params, searchParams]);
  const locale = authEntryLocale(lang);
  return <LivingShell locale={locale}><AgreementCertificateView agreementId={agreementId} surface="participant" locale={locale} /></LivingShell>;
}
