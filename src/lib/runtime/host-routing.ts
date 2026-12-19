import { classifyHost, hostConfig, normalizeHostname, type HostClassification } from "@/lib/runtime/host";
import { isCacheablePublicPage } from "@/lib/marketing/navigation";

/**
 * Where a request should go, decided from its HOST and path together.
 *
 * Every decision here is host canonicalization, and none of it needs a session — which is why it runs
 * before the Supabase client is constructed in the proxy. A redirect issued here can never carry a
 * rotated Set-Cookie, so it is safe to emit without the private/no-store discipline that applies once
 * the session client exists.
 */
export type RoutingDecision =
  /** Serve this request on this host. */
  | { type: "continue" }
  /** Send the caller elsewhere. Absolute when the host changes, path-only when it does not. */
  | { type: "redirect"; location: string; permanent: boolean }
  /** Not a Crecy surface. The caller must fail closed rather than render anything. */
  | { type: "reject" };

/**
 * Operator/auth surfaces. Reaching one on the marketing host means somebody typed or bookmarked the
 * wrong origin; the answer is to canonicalize, not to run Crecy OS on the marketing site.
 */
const APP_SURFACE_PREFIXES = [
  "/app", "/onboarding", "/settings", "/platform", "/login", "/signup", "/auth", "/invitations",
  "/forgot-password", "/reset-password",
];
const ENTERPRISE_ASSESSMENT_API = "/api/v1/enterprise-assessments";
const RENTAL_PUBLIC_PREFIXES = ["/search", "/l", "/inquiries/verify", "/inquiries/conversation", "/tours/verify", "/applications"];
// Application capability endpoints must not be issued on an operator, owner,
// resident or marketing origin. Operator decisions belong on the app host.
const RENTAL_APPLICATION_PUBLIC_APIS = new Set([
  "/api/v1/rental-applications", "/api/v1/rental-applications/verify",
  "/api/v1/rental-applications/status", "/api/v1/rental-applications/withdraw",
  "/api/v1/rental-applications/recover", "/api/v1/rental-applications/recover/confirm",
  "/api/v1/rental-applications/evidence", "/api/v1/rental-applications/evidence/file",
]);
const RENTAL_APPLICATION_OPERATOR_APIS = new Set([
  "/api/v1/rental-applications/prepare", "/api/v1/rental-applications/close",
  "/api/v1/rental-applications/evidence-review", "/api/v1/rental-applications/evidence-review/file",
]);

function underPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** Root destination for each authenticated surface. The existing session gate does the rest. */
const ROOT_DESTINATION: Partial<Record<HostClassification["kind"], string>> = {
  app: "/app",
  owner: "/owner",
  "living-root": "/home",
  "living-community": "/home",
};

export function routeForHost(rawHost: string | null | undefined, pathname: string, search = ""): RoutingDecision {
  const classification = classifyHost(rawHost);
  const hostname = normalizeHostname(rawHost);
  const { marketing, rentals } = hostConfig();

  if (pathname === "/api/v1/rental-conversations" || pathname === "/api/v1/rental-conversations/manage") {
    const requiredHost = pathname.endsWith("/manage") ? "app" : "rentals";
    return classification.kind === requiredHost || classification.kind === "development"
      ? { type: "continue" } : { type: "reject" };
  }

  // B4 has origin-scoped public capability cookies. Never serve applicant
  // verification/status/withdrawal on an operator or other sibling origin.
  // Keep operator-only lease decisions on app.crecyos.com instead.
  if (RENTAL_APPLICATION_PUBLIC_APIS.has(pathname)) {
    return classification.kind === "rentals" || classification.kind === "development"
      ? { type: "continue" } : { type: "reject" };
  }
  if (RENTAL_APPLICATION_OPERATOR_APIS.has(pathname)) {
    return classification.kind === "app" || classification.kind === "development"
      ? { type: "continue" } : { type: "reject" };
  }
  // A future application endpoint must be explicitly assigned an origin first;
  // never inherit the broadly host-agnostic webhook/API fallback by accident.
  if (pathname.startsWith("/api/v1/rental-applications/")) return { type: "reject" };
  if (underPrefix(pathname, ["/api/v1/rental-agreements"])) {
    const surface = new URLSearchParams(search).get("surface");
    const allowed = (surface === "operator" && classification.kind === "app")
      || (surface === "participant" && (classification.kind === "living-root" || classification.kind === "living-community"));
    return allowed || classification.kind === "development" ? { type: "continue" } : { type: "reject" };
  }
  if (underPrefix(pathname, ["/documents/agreements"]) && classification.kind !== "development"
    && classification.kind !== "living-root" && classification.kind !== "living-community") {
    return classification.kind === "app" || classification.kind === "marketing"
      ? { type: "redirect", location: `https://${hostConfig().livingRoot}${pathname}${search}`, permanent: false }
      : { type: "reject" };
  }
  if (underPrefix(pathname, ["/app/agreements"]) && ["living-root", "living-community", "owner"].includes(classification.kind)) {
    return { type: "redirect", location: `https://${hostConfig().app}${pathname}${search}`, permanent: false };
  }
  if (underPrefix(pathname, ["/settings/billing", "/settings/organization-closure", "/settings/assisted-implementation", "/api/v1/billing", "/api/v1/portfolio-export", "/api/internal/providers/stripe-billing"])) {
    return classification.kind === "app" || classification.kind === "development"
      ? { type: "continue" } : { type: "reject" };
  }
  if (underPrefix(pathname, [ENTERPRISE_ASSESSMENT_API])) {
    return classification.kind === "marketing" || classification.kind === "development"
      ? { type: "continue" } : { type: "reject" };
  }
  if (underPrefix(pathname, ["/platform/assessments"]) && classification.kind !== "app"
    && classification.kind !== "development" && classification.kind !== "marketing" && classification.kind !== "rentals") {
    return { type: "reject" };
  }
  // All other infrastructure paths remain host-agnostic for webhooks/crawlers.
  // The push service worker must answer on the exact host that registers it: a redirected worker script
  // fails registration outright, so it is served as-is on every recognized surface.
  if (pathname.startsWith("/api/") || pathname === "/robots.txt" || pathname === "/sitemap.xml" || pathname === "/push-sw.js") {
    return classification.kind === "unknown" ? { type: "reject" } : { type: "continue" };
  }

  switch (classification.kind) {
    // Localhost, Playwright and *.vercel.app keep today's behavior exactly: every surface reachable,
    // no host redirects. Preview allowances stop here and never widen production acceptance.
    case "development":
      return { type: "continue" };

    case "unknown":
      return { type: "reject" };

    // Reserved by FD-037, nothing built behind it.
    case "vendor":
      return { type: "reject" };

    case "marketing": {
      // Defensive canonicalization; Vercel owns the primary www redirect. Guarded against a loop by
      // only firing when the host really is the www label of the marketing apex.
      if (hostname === `www.${marketing}`) {
        return { type: "redirect", location: `https://${marketing}${pathname}${search}`, permanent: true };
      }
      if (underPrefix(pathname, APP_SURFACE_PREFIXES)) {
        return { type: "redirect", location: `https://${hostConfig().app}${pathname}${search}`, permanent: false };
      }
      if (underPrefix(pathname, RENTAL_PUBLIC_PREFIXES)) {
        return { type: "redirect", location: `https://${rentals}${pathname}${search}`, permanent: false };
      }
      return { type: "continue" };
    }

    case "rentals": {
      if (pathname === "/") {
        return { type: "redirect", location: `/search${search}`, permanent: false };
      }
      if (underPrefix(pathname, RENTAL_PUBLIC_PREFIXES)
        || pathname.startsWith("/_next/")
        || pathname === "/favicon.ico"
        || pathname === "/opengraph-image") {
        return { type: "continue" };
      }
      if (underPrefix(pathname, APP_SURFACE_PREFIXES)) {
        return { type: "redirect", location: `https://${hostConfig().app}${pathname}${search}`, permanent: false };
      }
      if (isCacheablePublicPage(pathname)) {
        return { type: "redirect", location: `https://${marketing}${pathname}${search}`, permanent: false };
      }
      return { type: "reject" };
    }

    default: {
      // app | owner | living-root | living-community.
      const root = ROOT_DESTINATION[classification.kind];
      if (root && pathname === "/") {
        return { type: "redirect", location: `${root}${search}`, permanent: false };
      }
      // Only the operator surface is self-serve. A resident or owner reaches Crecy by invitation --
      // they cannot create their own tenancy or ownership interest -- so /signup on their host is a
      // dead end that ends in an organization they would be alone inside. Send them to sign in
      // instead. Path-only, so it stays on the host they arrived on.
      if (classification.kind !== "app" && underPrefix(pathname, ["/signup"])) {
        return { type: "redirect", location: `/login${search}`, permanent: false };
      }
      // A landlord share link always canonicalizes to the rentals host.
      if (underPrefix(pathname, RENTAL_PUBLIC_PREFIXES)) {
        return { type: "redirect", location: `https://${rentals}${pathname}${search}`, permanent: false };
      }
      // A marketing page reached on a product host canonicalizes back to the marketing origin, so
      // app.crecyos.com/pricing cannot become a second copy of the public site.
      if (isCacheablePublicPage(pathname)) {
        return { type: "redirect", location: `https://${marketing}${pathname}${search}`, permanent: false };
      }
      return { type: "continue" };
    }
  }
}

/**
 * Whether a pathname may be served from the shared public cache ON THIS HOST.
 *
 * Host first, path second, and that order is the security requirement: `app.crecyos.com/` has the
 * pathname `/`, and treating it as the cacheable marketing homepage on that basis alone is exactly the
 * confusion this exists to prevent.
 */
export function isCacheablePublicRequest(rawHost: string | null | undefined, pathname: string): boolean {
  const kind = classifyHost(rawHost).kind;
  if (kind !== "marketing" && kind !== "development") return false;
  return isCacheablePublicPage(pathname);
}

/**
 * Public HTML that must not construct the Supabase session client.
 *
 * Marketing pages are session-independent AND shared-cacheable. Rental share pages are also
 * session-independent, but deliberately no-store because their availability and short-lived media URLs
 * can change immediately when a landlord pauses, closes, edits or rotates a listing.
 */
export function isSessionIndependentPublicRequest(
  rawHost: string | null | undefined,
  pathname: string,
): boolean {
  const kind = classifyHost(rawHost).kind;
  if (isCacheablePublicRequest(rawHost, pathname)) return true;
  if (pathname === ENTERPRISE_ASSESSMENT_API && (kind === "marketing" || kind === "development")) return true;
  if ((kind === "rentals" || kind === "development") && underPrefix(pathname, RENTAL_PUBLIC_PREFIXES)) {
    return true;
  }
  return false;
}
