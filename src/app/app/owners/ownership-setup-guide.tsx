import Link from "next/link";
import { redirect } from "next/navigation";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { getFirstPropertyOwnershipSetup } from "@/lib/data/ownership-setup";
import { workspaceHomePath } from "@/lib/organization/onboarding-copy";
import { parseOwnershipSetupScope } from "@/lib/organization/ownership-setup";

export type OwnershipSetupQuery = { setupWorkspace?: unknown; setupProperty?: unknown; lang?: unknown };

export function ordinaryOwnersHref(locale: AuthEntryLocale) {
  return locale === "es-MX" ? "/app/owners?lang=es-MX" : "/app/owners";
}

export async function readOwnershipSetupGuide(organizationId: string | null, params: OwnershipSetupQuery) {
  const locale = authEntryLocale(params.lang);
  const scope = parseOwnershipSetupScope(params);
  if (scope.mode === "none") return { mode: "ordinary", locale } as const;
  if (scope.mode === "invalid") return { mode: "unavailable", locale } as const;
  if (organizationId !== scope.organizationId) redirect(workspaceHomePath(locale));

  const setup = await getFirstPropertyOwnershipSetup(scope.organizationId, scope.propertyId);
  if (setup.mode === "none") return { mode: "ineligible", locale, propertyId: scope.propertyId } as const;
  if (setup.mode !== "ready" || setup.target.organizationId !== scope.organizationId || setup.target.propertyId !== scope.propertyId) {
    return { mode: "unavailable", locale } as const;
  }
  return { mode: "ready", locale, target: setup.target } as const;
}

export function OwnershipSetupNotice({ locale, propertyName, recorded = false }: {
  locale: AuthEntryLocale; propertyName?: string; recorded?: boolean;
}) {
  return <Alert variant={propertyName ? "info" : "warning"}>
    <AlertTitle>{recorded ? "Property ownership recorded" : propertyName ? "Set up property ownership" : "Property ownership setup unavailable"}</AlertTitle>
    <AlertDescription>
      <p>{recorded ? <>A recorded holding for <strong>{propertyName}</strong> is shown below.</>
        : propertyName ? <>Record an owner’s share and effective dates for <strong>{propertyName}</strong>.</>
          : "Return to the command center to review the current setup, or open the owner directory."}</p>
      <div className="mt-2 flex flex-wrap gap-4">
        <Link href={workspaceHomePath(locale)} className="font-semibold underline">Return to command center</Link>
        {!propertyName ? <Link href={ordinaryOwnersHref(locale)} className="font-semibold underline">Open owner directory</Link> : null}
      </div>
    </AlertDescription>
  </Alert>;
}
