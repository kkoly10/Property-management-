import { Building2 } from "lucide-react";
import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { PricingIntent } from "@/lib/marketing/acquisition";
import { setupPricingLabel, WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";

const labels = {
  "en-US": {
    portfolio: "Add properties manually or start with an import.",
    book: "Set up an entity and accounting book before adding properties.",
    portfolioLink: "Set up portfolio",
    bookLink: "Set up accounting book",
  },
  "es-MX": {
    portfolio: "Agrega propiedades manualmente o empieza con una importación.",
    book: "Configura una entidad y un libro contable antes de agregar propiedades.",
    portfolioLink: "Configura tu portafolio",
    bookLink: "Configura el libro contable",
  },
};

export function WorkspaceSetupNotice({ hasBook, pricing, locale }: {
  hasBook: boolean; pricing: PricingIntent | null; locale: AuthEntryLocale;
}) {
  const copy = labels[locale];
  const path = hasBook ? "/onboarding/property" : "/onboarding/entity";
  const href = locale === "es-MX" ? `${path}?lang=es-MX` : path;

  return <Alert variant="info" lang={locale}>
    <Building2 aria-hidden="true" className="h-5 w-5" />
    <AlertTitle>{WORKSPACE_SETUP_COPY[locale].continueHeading}</AlertTitle>
    <AlertDescription>
      {hasBook ? copy.portfolio : copy.book}
      {pricing ? <p className="mt-1">
        {WORKSPACE_SETUP_COPY[locale].planPreference} {setupPricingLabel(locale, pricing)}.
      </p> : null}
      <Link href={href} className="mt-2 inline-block font-semibold underline underline-offset-4">
        {hasBook ? copy.portfolioLink : copy.bookLink}
      </Link>
    </AlertDescription>
  </Alert>;
}
