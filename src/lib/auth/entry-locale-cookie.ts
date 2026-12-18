import { NextResponse, type NextRequest } from "next/server";
import { ENTRY_LOCALE_COOKIE, entryLocaleToRemember, rememberedEntryLocalePath } from "@/lib/auth/entry-locale";

const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

function isPageRead(request: NextRequest) {
  return (request.method === "GET" || request.method === "HEAD") && !request.nextUrl.pathname.startsWith("/api/");
}

/**
 * A prefetch is the browser fetching a link the visitor has only seen, not chosen. Next's router marks
 * its prefetches with `next-router-prefetch` (segment prefetches add `next-router-segment-prefetch`);
 * browser speculation sends `sec-purpose`/`purpose: prefetch`. Without this check, an English sign-in
 * page that merely shows its "Español" link switched every visitor's remembered language to Spanish.
 */
function isPrefetch(request: NextRequest) {
  const headers = request.headers;
  if (headers.has("next-router-prefetch") || headers.has("next-router-segment-prefetch")) return true;
  return /prefetch|prerender/i.test(`${headers.get("sec-purpose") ?? ""} ${headers.get("purpose") ?? ""}`);
}

/**
 * Sends an entry page that arrived without `lang` to the same address with the remembered Spanish
 * choice made explicit. Decided before the session client runs, like the host redirects, so this
 * response never carries a rotated session cookie. Next follows a proxy redirect for client-side
 * navigations as well as full page loads.
 */
export function rememberedEntryLocaleRedirect(request: NextRequest): NextResponse | null {
  if (!isPageRead(request)) return null;
  const path = rememberedEntryLocalePath(
    request.nextUrl.pathname,
    request.nextUrl.searchParams,
    request.cookies.get(ENTRY_LOCALE_COOKIE)?.value,
  );
  if (!path) return null;
  const response = NextResponse.redirect(new URL(path, request.nextUrl), 307);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

/** Remembers an explicit `lang` choice, or forgets Spanish when English is chosen. */
export function rememberEntryLocale(request: NextRequest, response: NextResponse): NextResponse {
  if (!isPageRead(request) || isPrefetch(request)) return response;
  const choice = entryLocaleToRemember(request.nextUrl.searchParams, request.cookies.get(ENTRY_LOCALE_COOKIE)?.value);
  if (!choice) return response;
  if (choice === "es-MX") {
    response.cookies.set(ENTRY_LOCALE_COOKIE, "es-MX", {
      path: "/",
      maxAge: ONE_YEAR_SECONDS,
      sameSite: "lax",
      httpOnly: true,
      secure: request.nextUrl.protocol === "https:",
    });
  } else {
    response.cookies.set(ENTRY_LOCALE_COOKIE, "", { path: "/", maxAge: 0 });
  }
  // A response that sets a cookie must never be stored in a shared cache.
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
