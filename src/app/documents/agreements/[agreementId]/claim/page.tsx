import { notFound } from "next/navigation";
import { z } from "zod";
import { AgreementClaim } from "@/components/agreements/agreement-claim";
import { LivingShell } from "@/components/living/living-shell";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("Claim an agreement", "Reclamar un acuerdo");

export const dynamic = "force-dynamic";

export default async function ClaimSigningAccessPage({ params, searchParams }: {
  params: Promise<{ agreementId: string }>; searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const [{ agreementId }, { lang }] = await Promise.all([params, searchParams]);
  const id = z.uuid().safeParse(agreementId);
  if (!id.success) notFound();
  const locale = authEntryLocale(lang);
  return <LivingShell locale={locale}><AgreementClaim agreementId={id.data} initialLocale={locale} /></LivingShell>;
}
