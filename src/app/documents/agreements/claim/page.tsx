import { AgreementClaim } from "@/components/agreements/agreement-claim";
import { LivingShell } from "@/components/living/living-shell";
import { authEntryLocale } from "@/lib/auth/entry-locale";

export const dynamic = "force-dynamic";

export default async function SigningInvitationPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const { lang } = await searchParams;
  return <LivingShell><AgreementClaim initialLocale={authEntryLocale(lang)} /></LivingShell>;
}
