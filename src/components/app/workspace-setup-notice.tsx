import { Building2 } from "lucide-react";
import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { FirstPortfolioImportResume } from "@/lib/data/imports";
import type { PricingIntent } from "@/lib/marketing/acquisition";
import { setupPricingLabel, WORKSPACE_SETUP_COPY } from "@/lib/organization/onboarding-copy";
import { portalHref } from "@/lib/portal-href";

const labels = {
  "en-US": {
    portfolio: "Add properties manually or start with an import.",
    book: "Set up an entity and accounting book before adding properties.",
    portfolioLink: "Set up portfolio",
    bookLink: "Set up accounting book",
    validated: "Review the saved validation before importing your first portfolio.",
    reviewImport: "Review validated import",
    multiple: "More than one of your imports has saved validation. Choose the import you want to review.",
    openImports: "Open Import Center",
    cannotCheck: "Saved import progress is unavailable. You can still open portfolio setup.",
  },
  "es-MX": {
    portfolio: "Agrega propiedades manualmente o empieza con una importación.",
    book: "Configura una entidad y un libro contable antes de agregar propiedades.",
    portfolioLink: "Configura tu portafolio",
    bookLink: "Configura el libro contable",
    validated: "Revisa la validación guardada antes de importar tu primer portafolio.",
    reviewImport: "Revisa la importación validada",
    multiple: "Ya guardaste la validación de más de una importación. Elige cuál quieres revisar.",
    openImports: "Abre el centro de importaciones",
    cannotCheck: "El progreso guardado de tus importaciones no está disponible. Puedes abrir la configuración del portafolio.",
  },
};

export function WorkspaceSetupNotice({ hasBook, pricing, locale, importResume }: {
  hasBook: boolean; pricing: PricingIntent | null; locale: AuthEntryLocale; importResume?: FirstPortfolioImportResume;
}) {
  const copy = labels[locale];
  const path = hasBook ? "/onboarding/property" : "/onboarding/entity";
  const resume = hasBook ? importResume : undefined;
  const messages = { exact: copy.validated, multiple: copy.multiple, unavailable: copy.cannotCheck, none: copy.portfolio };
  const resumeLink = resume?.mode === "exact" ? { href: `/app/imports/${resume.jobId}`, label: copy.reviewImport }
    : resume?.mode === "multiple" ? { href: "/app/imports", label: copy.openImports } : null;

  return <Alert variant="info" lang={locale}>
    <Building2 aria-hidden="true" className="h-5 w-5" />
    <AlertTitle>{WORKSPACE_SETUP_COPY[locale].continueHeading}</AlertTitle>
    <AlertDescription>
      {hasBook ? messages[resume?.mode ?? "none"] : copy.book}
      {pricing ? <p className="mt-1">
        {WORKSPACE_SETUP_COPY[locale].planPreference} {setupPricingLabel(locale, pricing)}.
      </p> : null}
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
        {resumeLink && <Link href={portalHref(resumeLink.href, locale)} className="font-semibold underline underline-offset-4">
          {resumeLink.label}
        </Link>}
        <Link href={portalHref(path, locale)} className="font-semibold underline underline-offset-4">
          {hasBook ? copy.portfolioLink : copy.bookLink}
        </Link>
      </div>
    </AlertDescription>
  </Alert>;
}
