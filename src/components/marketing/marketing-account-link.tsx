"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, type ComponentProps } from "react";
import { AUTH_ENTRY_COPY } from "@/lib/auth/entry-copy";
import { authEntryPath, authEntryQueryLocale } from "@/lib/auth/entry-locale";
import { customerPathFrom } from "@/lib/marketing/acquisition";
import { PRICING_ENTRY_COPY } from "@/lib/marketing/pricing-entry-copy";

type MarketingAccountLinkProps = Omit<ComponentProps<typeof Link>, "href" | "lang"> & {
  route: "/login" | "/signup";
};

function ScopedAccountLink({ route, children, ...props }: MarketingAccountLinkProps) {
  const pathname = usePathname();
  const query = useSearchParams();
  const localizedEntry = pathname === "/pricing" || pathname === "/landlords";
  const locale = localizedEntry && query ? authEntryQueryLocale(query) : "en-US";
  const pricingPaths = pathname === "/pricing" ? query?.getAll("path") : undefined;
  const path = pathname === "/landlords" ? "self_managing"
    : pricingPaths?.length === 1 ? customerPathFrom(pricingPaths[0]) : null;
  const href = route === "/signup"
    ? authEntryPath(route, locale, { signup: { path, pricing: null } })
    : authEntryPath(route, locale);
  const spanishLabel = route === "/signup" ? PRICING_ENTRY_COPY["es-MX"].startFree : AUTH_ENTRY_COPY["es-MX"].signIn;

  return <Link {...props} href={href} lang={locale === "es-MX" ? locale : undefined}>{locale === "es-MX" ? spanishLabel : children}</Link>;
}

export function MarketingAccountLink({ route, children, ...props }: MarketingAccountLinkProps) {
  return (
    <Suspense fallback={<Link {...props} href={route}>{children}</Link>}>
      <ScopedAccountLink {...props} route={route}>{children}</ScopedAccountLink>
    </Suspense>
  );
}
