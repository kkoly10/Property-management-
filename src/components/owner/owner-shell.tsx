import Link from "next/link";
import { Bell, FileText, MessageSquareText } from "lucide-react";
import { Wordmark } from "@/components/brand/wordmark";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { SurfaceTheme } from "@/components/crecy/surface-theme";
import { OwnerNavigation } from "@/components/owner/owner-navigation";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";
import { cn } from "@/lib/utils";

const ownerShellCopy = {
  "en-US": {
    ownership: "Private ownership", visibility: "Financial visibility", messages: "Owner messages",
    documents: "Owner documents", preferences: "Owner preferences",
    defaultTitle: "Owner Dashboard", defaultDescription: "Statements, distributions, and approvals",
    description: "Statements and remittances reflect finalized records supplied by your property operator.",
  },
  "es-MX": {
    ownership: "Portal privado de propietarios", visibility: "Registros financieros", messages: "Mensajes del propietario",
    documents: "Documentos del propietario", preferences: "Preferencias del propietario",
    defaultTitle: "Panel del propietario", defaultDescription: "Estados de cuenta, distribuciones y aprobaciones",
    description: "Los estados de cuenta y las distribuciones reflejan los registros finalizados por el administrador de tu propiedad.",
  },
};

export function OwnerShell({
  children,
  chromeTitle,
  chromeDescription,
  chromeLocale = "en-US",
  mainClassName,
}: {
  children: React.ReactNode;
  chromeTitle?: string;
  chromeDescription?: string;
  chromeLocale?: AuthEntryLocale;
  mainClassName?: string;
}) {
  const copy = ownerShellCopy[chromeLocale];
  return (
    <SurfaceTheme surface="owner" className="min-h-screen bg-[var(--surface-canvas)]">
      <div className="min-h-screen lg:grid lg:grid-cols-[236px_minmax(0,1fr)]">
        <aside lang={chromeLocale} className="hidden min-h-screen border-r bg-card print:hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:flex-col">
          <div className="flex h-[4.5rem] items-center border-b px-5">
            <Wordmark product="Owner" className="max-w-[8.8rem]" />
          </div>

          <div className="px-5 py-5">
            <p className="text-xs font-medium text-muted-foreground">{copy.ownership}</p>
            <p className="mt-1 text-sm font-semibold tracking-[-0.01em] text-foreground">{copy.visibility}</p>
          </div>

          <OwnerNavigation locale={chromeLocale} />

          <div className="mt-auto border-t px-4 py-4">
            <p className="text-xs leading-5 text-muted-foreground">
              {copy.description}
            </p>
          </div>
        </aside>

        <div className="min-w-0">
          <header className="sticky top-0 z-30 border-b bg-card/95 backdrop-blur print:hidden supports-[backdrop-filter]:bg-card/90">
            <div className="mx-auto flex h-[4.5rem] max-w-[1380px] items-center gap-4 gutter-4 sm:gutter-6 lg:gutter-8">
              <div className="shrink-0 lg:hidden">
                <Wordmark product="Owner" className="max-w-[8rem]" />
              </div>

              <div lang={chromeLocale} className="hidden min-w-0 flex-1 lg:block">
                <p className="text-sm font-semibold tracking-[-0.01em] text-foreground">{chromeTitle ?? copy.defaultTitle}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">{chromeDescription ?? copy.defaultDescription}</p>
              </div>

              <div lang={chromeLocale} className="ml-auto flex items-center gap-1">
                <Link href={portalHref("/owner/messages", chromeLocale)} aria-label={copy.messages} className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:h-9 sm:w-9">
                  <MessageSquareText aria-hidden="true" className="h-[1.05rem] w-[1.05rem]" />
                </Link>
                <Link href={portalHref("/owner/documents", chromeLocale)} aria-label={copy.documents} className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:h-9 sm:w-9">
                  <FileText aria-hidden="true" className="h-[1.05rem] w-[1.05rem]" />
                </Link>
                <Link href={portalHref("/owner/preferences", chromeLocale)} aria-label={copy.preferences} className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:h-9 sm:w-9">
                  <Bell aria-hidden="true" className="h-[1.05rem] w-[1.05rem]" />
                </Link>
                <SignOutButton compact locale={chromeLocale} />
              </div>
            </div>
          </header>

          <main className={cn("mx-auto max-w-[1380px] gutter-4 py-6 print:max-w-none print:p-0 sm:gutter-6 sm:py-8 lg:gutter-8", mainClassName)}>{children}</main>
          <OwnerNavigation compact locale={chromeLocale} />
          <div aria-hidden="true" className="h-20 print:hidden lg:hidden" />
        </div>
      </div>
    </SurfaceTheme>
  );
}
