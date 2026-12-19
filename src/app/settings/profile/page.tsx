import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, CircleAlert, UserRound } from "lucide-react";
import type { Metadata } from "next";
import { Wordmark } from "@/components/brand/wordmark";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { safeRedirectPath } from "@/lib/auth/redirect";
import { getStaffPhotos } from "@/lib/data/staff-photos";
import { getOrganizationContext } from "@/lib/organization/context";
import { portalHref } from "@/lib/portal-href";
import { Button } from "@/components/ui/button";
import { StaffPhotoForm } from "./staff-photo-form";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Your photo" };

const pageCopy = {
  "en-US": {
    back: "Back", section: "Your profile", title: "Your photo",
    description: "Residents see your photo and first name on repair requests assigned to you, so they know who is coming. Colleagues in this workspace see it too.",
    seenAs: (name: string) => `Residents see you as ${name}.`,
    noName: "Residents see your photo without a name until you add your name to your account.",
    unavailable: "Your photo cannot be loaded right now", refresh: "Refresh the page in a moment.",
  },
  "es-MX": {
    back: "Volver", section: "Tu perfil", title: "Tu foto",
    description: "Los residentes ven tu foto y tu nombre en las solicitudes de reparación que tienes asignadas, para saber quién va a ir. Tus colegas de este espacio de trabajo también la ven.",
    seenAs: (name: string) => `Los residentes te ven como ${name}.`,
    noName: "Los residentes ven tu foto sin nombre hasta que agregues tu nombre a tu cuenta.",
    unavailable: "No se puede cargar tu foto en este momento", refresh: "Actualiza la página en un momento.",
  },
};

export default async function StaffProfilePage({ searchParams }: {
  searchParams: Promise<{ returnTo?: string | string[]; lang?: string | string[] }>;
}) {
  const [context, query] = await Promise.all([getOrganizationContext(), searchParams]);
  if (context.state === "none") redirect("/onboarding/organization");
  const locale = authEntryLocale(query.lang);
  const text = pageCopy[locale];
  const destination = safeRedirectPath(typeof query.returnTo === "string" ? query.returnTo : undefined, "");
  const returnTo = destination || portalHref("/settings", locale);
  const organizationId = context.state === "active" ? context.active.organizationId
    : context.state === "setup" ? context.organizations[0]?.organizationId : undefined;
  const result = organizationId ? await getStaffPhotos(organizationId) : { mode: "error" as const, photos: null };

  return (
    <div lang={locale} className="min-h-screen bg-[#f6f8fb]">
      <header className="border-b bg-white">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-5">
          <Wordmark />
          <Button variant="ghost" size="sm" asChild><Link href={returnTo}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{text.back}</Link></Button>
        </div>
      </header>
      <main className="mx-auto max-w-3xl space-y-6 p-5 sm:py-8">
        <div>
          <p className="flex items-center gap-2 text-sm font-semibold text-primary"><UserRound aria-hidden="true" className="h-4 w-4" />{text.section}</p>
          <h1 className="mt-1 text-3xl font-semibold tracking-[-0.035em]">{text.title}</h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted-foreground">{text.description}</p>
        </div>
        {!organizationId || result.mode === "error" || !result.photos ? (
          <Alert variant="destructive"><CircleAlert aria-hidden="true" className="h-5 w-5" /><AlertTitle>{text.unavailable}</AlertTitle><AlertDescription>{text.refresh}</AlertDescription></Alert>
        ) : (
          <section className="space-y-4 rounded-xl border bg-card p-5 sm:p-6">
            <StaffPhotoForm organizationId={organizationId} membershipId={result.photos.membershipId} name={result.photos.publicName}
              initialStatus={result.photos.photoUploadStatus}
              hasPhoto={result.photos.membersWithPhoto.includes(result.photos.membershipId)}
              disabled={result.mode !== "ready"} locale={locale} />
            <p className="border-t pt-4 text-sm text-muted-foreground">
              {result.photos.publicName ? text.seenAs(result.photos.publicName) : text.noName}
            </p>
          </section>
        )}
      </main>
    </div>
  );
}
