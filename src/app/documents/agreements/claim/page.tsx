import { AgreementClaim } from "@/components/agreements/agreement-claim";
import { LivingShell } from "@/components/living/living-shell";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Claim an agreement", "Reclamar un acuerdo");

export const dynamic = "force-dynamic";

export default async function SigningInvitationPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const { lang } = await searchParams;
  const locale = authEntryLocale(lang);
  return <LivingShell locale={locale}><AgreementClaim initialLocale={locale} /></LivingShell>;
}
