"use client";

import { Check } from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { authEntryQueryLocale } from "@/lib/auth/entry-locale";
import { customerPathFrom } from "@/lib/marketing/acquisition";

const paths = ["/onboarding/organization", "/onboarding/entity", "/onboarding/property"];
const labels = {
  "en-US": {
    heading: "Setup progress",
    professional: ["Workspace", "Entity & book", "First property"],
    rental: ["Rental workspace"],
  },
  "es-MX": {
    heading: "Avance de la configuración",
    professional: ["Espacio de trabajo", "Entidad y libro", "Primera propiedad"],
    rental: ["Espacio para rentas"],
  },
};

export function OnboardingSteps({
  hasOrganization,
  hasBook,
  hasInventory,
  selfManaging,
}: {
  hasOrganization: boolean;
  hasBook: boolean;
  hasInventory: boolean;
  selfManaging: boolean;
}) {
  const pathname = usePathname();
  const query = useSearchParams();
  const locale = query ? authEntryQueryLocale(query) : "en-US";
  const copy = labels[locale];
  const activeIndex = Math.max(0, paths.indexOf(pathname));
  const entry = pathname === paths[0] || pathname === "/onboarding/continue";
  const requestedPaths = entry ? query?.getAll("path") ?? [] : [];
  const requestedPath = customerPathFrom(requestedPaths.length === 1 ? requestedPaths[0] : null);
  // Entry links choose the presentation. Only the server's records count toward completion.
  const showRentalSteps = pathname === "/onboarding/landlord" || (requestedPath ? requestedPath === "self_managing" : selfManaging);
  const visibleSteps = showRentalSteps ? copy.rental : copy.professional;
  const completed = activeIndex === 0 ? [] : [hasOrganization, hasBook, hasInventory];

  return (
    <aside lang={locale} aria-label={copy.heading}>
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-muted-foreground">{copy.heading}</p>
      <ol className="mt-5 grid grid-cols-3 gap-2 lg:flex lg:flex-col lg:gap-3">
        {visibleSteps.map((label, index) => {
          const complete = completed[index];
          const active = index === activeIndex;

          return (
            <li key={paths[index]} className="flex min-w-0 flex-col items-center gap-2 text-center lg:flex-row lg:gap-3 lg:text-left" aria-current={active ? "step" : undefined}>
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold lg:h-7 lg:w-7 ${active ? "border-primary bg-primary text-white" : complete ? "border-success bg-[#ecfdf3] text-success" : "bg-card text-muted-foreground"}`}>
                {complete ? <Check aria-hidden="true" className="h-4 w-4" /> : index + 1}
              </span>
              <span className={`text-xs font-medium leading-4 sm:text-sm ${active ? "text-foreground" : "text-muted-foreground"}`}>{label}</span>
            </li>
          );
        })}
      </ol>
    </aside>
  );
}
