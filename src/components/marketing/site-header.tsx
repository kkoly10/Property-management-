import Link from "next/link";
import { Wordmark } from "@/components/brand/wordmark";
import { Button } from "@/components/ui/button";
import { MARKETING_NAV_LINKS, PRIMARY_MARKETING_ROUTES, RENTAL_SEARCH_LINK } from "@/lib/marketing/navigation";
import { authEntryPath } from "@/lib/auth/entry-locale";
import { RENTAL_DISCOVERY_ENABLED } from "@/lib/marketing/rental-discovery";
import { originForAudience } from "@/lib/runtime/host";
import { MarketingAccountLink } from "./marketing-account-link";

/**
 * Residents and owners sign in on their own portals, not the operator sign-in. Each link goes to the
 * portal's own origin (crecyliving.com, owner.crecyos.com) and also names its landing page, so the
 * link still lands in the right portal where every portal shares one host (preview deployments).
 */
function portalSignInLinks() {
  return [
    { label: "Resident sign-in", href: `${originForAudience("resident")}${authEntryPath("/login", "en-US", { next: "/home" })}` },
    { label: "Owner sign-in", href: `${originForAudience("owner")}${authEntryPath("/login", "en-US", { next: "/owner" })}` },
  ];
}

export function SiteHeader() {
  const portals = portalSignInLinks();
  return (
    <header className="sticky top-0 z-40 border-b border-border/80 bg-card/96 backdrop-blur supports-[backdrop-filter]:bg-card/92">
      {/* Allow the bar to grow if text-only zoom makes its controls wrap. */}
      <div className="mx-auto flex min-h-[4.5rem] max-w-[1280px] flex-wrap items-center gap-x-6 gap-y-3 px-5 py-3 lg:px-8">
        <input
          type="checkbox"
          id="marketing-menu"
          // `lg:hidden` keeps this out of the tab order above the crossover. Without it a desktop
          // keyboard user meets an "Open menu" stop for a control that is not on screen.
          className="peer sr-only lg:hidden"
          aria-label="Open menu"
          aria-controls="marketing-mobile-menu"
        />

        <div className="mr-auto flex min-w-0 items-center lg:mr-0">
          <Link href="/" aria-label="Crecy home" className="w-fit">
            <Wordmark className="max-w-[128px] sm:max-w-[139px]" />
          </Link>
        </div>

        <nav aria-label="Primary" className="hidden min-w-0 flex-1 flex-wrap items-center justify-center gap-x-7 gap-y-2 lg:flex">
          {PRIMARY_MARKETING_ROUTES.map((route) => (
            <Link
              key={route.href}
              href={route.href}
              className="inline-flex min-h-9 items-center text-sm font-medium transition-colors hover:text-primary"
            >
              {route.label}
            </Link>
          ))}
        </nav>

        <div className="hidden min-w-0 flex-wrap items-center justify-end gap-2 lg:flex">
          {RENTAL_DISCOVERY_ENABLED ? (
            <Button asChild variant="ghost" size="sm">
              <Link href={RENTAL_SEARCH_LINK.href}>{RENTAL_SEARCH_LINK.label}</Link>
            </Button>
          ) : null}
          {portals.map((portal) => (
            <Button key={portal.label} asChild variant="ghost" size="sm"><a href={portal.href}>{portal.label}</a></Button>
          ))}
          <Button asChild variant="ghost" size="sm"><MarketingAccountLink route="/login">Sign in</MarketingAccountLink></Button>
          <Button asChild size="sm"><MarketingAccountLink route="/signup">Start free</MarketingAccountLink></Button>
        </div>

        <label
          htmlFor="marketing-menu"
          className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-md border peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-2 lg:hidden"
        >
          <span className="sr-only">Menu</span>
          <svg aria-hidden="true" viewBox="0 0 20 20" className="h-5 w-5">
            <path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          </svg>
        </label>

        <div
          id="marketing-mobile-menu"
          className="absolute inset-x-0 top-full hidden max-h-[65dvh] overflow-y-auto border-b bg-card p-5 shadow-[var(--shadow-panel)] peer-checked:block lg:!hidden"
        >
          <nav aria-label="Primary mobile" className="flex flex-col">
            {MARKETING_NAV_LINKS.map((route) => (
              <Link key={route.href} href={route.href} className="border-b px-1 py-3 text-base font-medium last:border-0">
                {route.label}
              </Link>
            ))}
          </nav>
          <div className="mt-5 grid grid-cols-2 gap-2">
            <Button asChild variant="outline"><MarketingAccountLink route="/login">Sign in</MarketingAccountLink></Button>
            <Button asChild><MarketingAccountLink route="/signup">Start free</MarketingAccountLink></Button>
            {portals.map((portal) => (
              <Button key={portal.label} asChild variant="ghost"><a href={portal.href}>{portal.label}</a></Button>
            ))}
          </div>
        </div>
      </div>
    </header>
  );
}
