import Link from "next/link";
import { redirect } from "next/navigation";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { getRentalWorkspace } from "@/lib/data/homeowner-rentals";
import { getInventorySetupDraft } from "@/lib/organization/setup";
import { RentalSetupForm } from "./rental-setup-form";
import { RENTAL_SETUP_COPY } from "./rental-setup-copy";
import { localizedTitle } from "@/components/auth/page-title";
export const dynamic = "force-dynamic";
export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  return localizedTitle({ "en-US": "Add a rental", "es-MX": "Agrega una renta" }, searchParams);
}

export default async function RentalSetupPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const [params, workspace] = await Promise.all([searchParams, getRentalWorkspace()]);
  const locale = authEntryLocale(params.lang);
  const copy = RENTAL_SETUP_COPY[locale];
  if (workspace.mode === "unavailable") redirect("/app");
  const draft = workspace.mode === "ready" && workspace.organization
    ? await getInventorySetupDraft(workspace.organization.organizationId, "rental") : null;
  const setupUnavailable = workspace.mode === "error" || (workspace.mode === "ready" && draft === null);
  return <div lang={locale} className="mx-auto max-w-3xl space-y-7">
    <Link href={locale === "es-MX" ? "/app/rentals?lang=es-MX" : "/app/rentals"} className="text-sm font-medium text-primary">{copy.back}</Link>
    <header><h1 className="text-3xl font-semibold tracking-tight">{copy.title}</h1>
      <p className="mt-3 leading-7 text-muted-foreground">{copy.description}</p></header>
    {setupUnavailable ? <p role="alert">{copy.unavailable}</p>
      : <RentalSetupForm key={`${workspace.actorId}:${workspace.organization?.organizationId}`} workspace={workspace} locale={locale}
          draft={draft ?? undefined} operationKey={draft?.operationKey ?? crypto.randomUUID()} />}
  </div>;
}
