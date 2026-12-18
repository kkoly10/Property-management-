import Link from "next/link";
import { ArrowRight, Bell, ClipboardCheck, FileText, ReceiptText } from "lucide-react";
import { PageHeader } from "@/components/crecy/page-header";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { LivingShell } from "@/components/living/living-shell";
import { authEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";
import { localizedTitle } from "@/lib/page-title";

export const generateMetadata = localizedTitle("More", "Más");

const moreCopy = {
  "en-US": {
    title: "More",
    description: "Everything else for your home.",
    links: [
      { href: "/documents", icon: FileText, title: "Documents", detail: "Your lease, notices, and things to sign" },
      { href: "/home/receipts", icon: ReceiptText, title: "Receipts", detail: "Receipts for payments that went through" },
      { href: "/home/inspections", icon: ClipboardCheck, title: "Condition inspections", detail: "Move-in and move-out condition reports" },
      { href: "/more/preferences", icon: Bell, title: "Preferences", detail: "Notifications, sign-in sessions, and privacy" },
    ],
  },
  "es-MX": {
    title: "Más",
    description: "Todo lo demás sobre tu vivienda.",
    links: [
      { href: "/documents", icon: FileText, title: "Documentos", detail: "Tu contrato, avisos y documentos para firmar" },
      { href: "/home/receipts", icon: ReceiptText, title: "Recibos", detail: "Recibos de los pagos confirmados" },
      { href: "/home/inspections", icon: ClipboardCheck, title: "Inspecciones del estado de la vivienda", detail: "Reportes del estado al mudarte y al salir" },
      { href: "/more/preferences", icon: Bell, title: "Preferencias", detail: "Notificaciones, sesiones y privacidad" },
    ],
  },
};

export default async function ResidentMorePage({ searchParams }: {
  searchParams: Promise<{ lang?: string | string[] }>;
}) {
  const locale = authEntryLocale((await searchParams).lang);
  const copy = moreCopy[locale];

  return (
    <LivingShell maxWidth="max-w-3xl" locale={locale}>
      <div lang={locale} className="space-y-6">
        <PageHeader title={copy.title} description={copy.description} />
        <nav aria-label={copy.title} className="overflow-hidden rounded-xl border bg-card">
          <ul className="divide-y">
            {copy.links.map(({ href, icon: Icon, title, detail }) => (
              <li key={href}>
                <Link
                  href={portalHref(href, locale)}
                  className="group grid min-h-16 grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-3 px-5 py-4 transition-colors hover:bg-[var(--brand-subtle)] sm:px-6"
                >
                  <Icon aria-hidden="true" className="h-5 w-5 text-primary" />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">{title}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{detail}</span>
                  </span>
                  <ArrowRight aria-hidden="true" className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-primary" />
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <SignOutButton locale={locale} />
      </div>
    </LivingShell>
  );
}
