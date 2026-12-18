"use client";

import Link from "next/link";
import { CreditCard, Home, MessageSquareText, MoreHorizontal, Plus } from "lucide-react";
import { usePathname } from "next/navigation";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { portalHref } from "@/lib/portal-href";
import { cn } from "@/lib/utils";

const items = {
  home: { label: { "en-US": "Home", "es-MX": "Inicio" }, href: "/home" },
  payments: { label: { "en-US": "Payments", "es-MX": "Pagos" }, href: "/payments/new" },
  requests: { label: { "en-US": "Requests", "es-MX": "Solicitudes" }, href: "/maintenance" },
  messages: { label: { "en-US": "Messages", "es-MX": "Mensajes" }, href: "/messages" },
  // The More tab opens an index (documents, receipts, inspections, preferences) so everything a phone
  // user cannot reach from the four other tabs is one tap away.
  more: { label: { "en-US": "More", "es-MX": "Más" }, href: "/more" },
};

const livingNavigationCopy = {
  "en-US": { resident: "Resident", createRequest: "New maintenance request", request: "Request" },
  "es-MX": { resident: "Portal de residentes", createRequest: "Nueva solicitud de mantenimiento", request: "Solicitud" },
};

function activeFor(pathname: string, href: string) {
  if (href === "/home") return pathname === "/home";
  if (href === "/payments/new") return pathname === "/home/receipts" || pathname.startsWith("/payments") || pathname.startsWith("/receipts");
  if (href === "/maintenance") return pathname.startsWith("/maintenance");
  if (href === "/messages") return pathname.startsWith("/messages");
  return pathname.startsWith("/more") || pathname.startsWith("/documents") || pathname.startsWith("/home/inspections")
    || pathname.startsWith("/settings/privacy");
}

export function LivingDesktopNavigation({ locale = "en-US" }: { locale?: AuthEntryLocale }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Crecy Living" lang={locale} className="hidden items-stretch self-stretch md:flex">
      {Object.values(items).map(({ label, href }) => {
        const active = activeFor(pathname, href);
        return (
          <Link
            key={href}
            href={portalHref(href, locale)}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative flex items-center px-3.5 text-sm font-medium transition-colors",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {label[locale]}
            {active ? <span className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-primary" /> : null}
          </Link>
        );
      })}
    </nav>
  );
}

export function LivingMobileNavigation({ locale = "en-US" }: { locale?: AuthEntryLocale }) {
  const pathname = usePathname();
  const copy = livingNavigationCopy[locale];
  const { home, payments, messages, more } = items;

  const itemClass = (active: boolean) => cn(
    "flex min-w-0 flex-1 flex-col items-center justify-center gap-1 py-1 text-[0.68rem] font-medium transition-colors",
    active ? "text-primary" : "text-muted-foreground",
  );

  return (
    <nav
      aria-label={copy.resident}
      lang={locale}
      // The `pb-[max(...)]` here was written for the iPhone home indicator but had never once
      // resolved above `.6rem`: without `viewport-fit=cover` on the document, every safe-area inset
      // reports 0px. The viewport export now sets it, so this clears the indicator for real — and
      // the horizontal padding has to follow, or in landscape the outer tabs sit under the notch.
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-card/96 pb-[max(.6rem,env(safe-area-inset-bottom))] pl-[calc(.5rem+env(safe-area-inset-left))] pr-[calc(.5rem+env(safe-area-inset-right))] pt-2 backdrop-blur print:hidden md:hidden"
    >
      <div className="mx-auto grid max-w-md grid-cols-5 items-end">
        <Link href={portalHref(home.href, locale)} aria-current={pathname === home.href ? "page" : undefined} className={itemClass(pathname === home.href)}>
          <Home aria-hidden="true" className="h-5 w-5" />
          {home.label[locale]}
        </Link>
        <Link
          href={portalHref(payments.href, locale)}
          aria-current={activeFor(pathname, payments.href) ? "page" : undefined}
          className={itemClass(activeFor(pathname, payments.href))}
        >
          <CreditCard aria-hidden="true" className="h-5 w-5" />
          {payments.label[locale]}
        </Link>

        <Link
          href={portalHref("/maintenance/new", locale)}
          aria-label={copy.createRequest}
          className="relative -mt-7 flex flex-col items-center gap-1 text-[0.68rem] font-semibold text-primary"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-full border-4 border-card bg-primary text-primary-foreground shadow-[0_8px_22px_rgba(6,118,71,.24)]">
            <Plus aria-hidden="true" className="h-5 w-5" />
          </span>
          {copy.request}
        </Link>

        <Link
          href={portalHref(messages.href, locale)}
          aria-current={activeFor(pathname, messages.href) ? "page" : undefined}
          className={itemClass(activeFor(pathname, messages.href))}
        >
          <MessageSquareText aria-hidden="true" className="h-5 w-5" />
          {messages.label[locale]}
        </Link>
        <Link
          href={portalHref(more.href, locale)}
          aria-current={activeFor(pathname, more.href) ? "page" : undefined}
          className={itemClass(activeFor(pathname, more.href))}
        >
          <MoreHorizontal aria-hidden="true" className="h-5 w-5" />
          {more.label[locale]}
        </Link>
      </div>
    </nav>
  );
}
