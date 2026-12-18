import Link from "next/link";
import { Bell, FileText, UserRound } from "lucide-react";
import { SurfaceTheme } from "@/components/crecy/surface-theme";
import { Wordmark } from "@/components/brand/wordmark";
import { LivingDesktopNavigation, LivingMobileNavigation } from "@/components/living/living-navigation";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";

const livingHeaderCopy = {
  "en-US": { documents: "Documents", notifications: "Notification preferences", preferences: "Resident preferences" },
  "es-MX": { documents: "Documentos", notifications: "Preferencias de notificaciones", preferences: "Preferencias del residente" },
};

export function LivingShell({
  children,
  maxWidth = "max-w-6xl",
  locale = "en-US",
}: {
  children: React.ReactNode;
  maxWidth?: string;
  locale?: AuthEntryLocale;
}) {
  const copy = livingHeaderCopy[locale];
  return (
    <SurfaceTheme surface="living" className="min-h-screen bg-[var(--surface-canvas)]">
      <div className="min-h-screen pb-24 md:pb-0">
        <header className="sticky top-0 z-30 border-b bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/90 print:hidden">
          <div className={`mx-auto flex h-16 ${maxWidth} items-center gap-5 gutter-4 sm:gutter-6`}>
            <div className="shrink-0">
              <Wordmark product="Living" className="max-w-[7.7rem] sm:max-w-[8.7rem]" />
            </div>

            <LivingDesktopNavigation locale={locale} />

            <div lang={locale} className="ml-auto flex items-center gap-1">
              <Link
                href={portalHref("/documents", locale)}
                aria-label={copy.documents}
                className="hidden h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:flex"
              >
                <FileText aria-hidden="true" className="h-[1.05rem] w-[1.05rem]" />
              </Link>
              <Link
                href={portalHref("/more/preferences", locale)}
                aria-label={copy.notifications}
                className="flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground sm:h-9 sm:w-9"
              >
                <Bell aria-hidden="true" className="h-[1.05rem] w-[1.05rem]" />
              </Link>
              <Link
                href={portalHref("/more/preferences", locale)}
                aria-label={copy.preferences}
                className="flex h-11 w-11 items-center justify-center rounded-full border text-muted-foreground transition-colors hover:border-[var(--brand)] hover:text-foreground sm:h-9 sm:w-9"
              >
                <UserRound aria-hidden="true" className="h-[1.05rem] w-[1.05rem]" />
              </Link>
            </div>
          </div>
        </header>

        <main className={`mx-auto ${maxWidth} gutter-4 py-6 sm:gutter-6 sm:py-8`}>
          {children}
        </main>

        <div className="print:hidden"><LivingMobileNavigation locale={locale} /></div>
      </div>
    </SurfaceTheme>
  );
}
