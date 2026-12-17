import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename } from "node:path";

export const distinctAuthRendererPort = 3243;
export const distinctAuthOrigins = {
  NEXT_PUBLIC_MARKETING_ORIGIN: "https://crecy-routing.test",
  NEXT_PUBLIC_SITE_URL: "https://app.crecy-routing.test",
  NEXT_PUBLIC_OWNER_ORIGIN: "https://owner.crecy-routing.test",
  NEXT_PUBLIC_RENTALS_ORIGIN: "https://rent.crecy-routing.test",
  NEXT_PUBLIC_LIVING_ROOT_DOMAIN: "crecy-living.test",
};
export const distinctRoutingSurfaces = {
  marketing: distinctAuthOrigins.NEXT_PUBLIC_MARKETING_ORIGIN,
  www: "https://www.crecy-routing.test",
  rentals: distinctAuthOrigins.NEXT_PUBLIC_RENTALS_ORIGIN,
  community: "https://maple.crecy-living.test",
  vendor: "https://vendor.crecy-routing.test",
  reservedCommunity: "https://admin.crecy-living.test",
  unknown: "https://unlisted-routing.test",
};
export const distinctAuthRequestOrigins = [
  distinctAuthOrigins.NEXT_PUBLIC_SITE_URL,
  distinctAuthOrigins.NEXT_PUBLIC_OWNER_ORIGIN,
  `https://${distinctAuthOrigins.NEXT_PUBLIC_LIVING_ROOT_DOMAIN}`,
  ...Object.values(distinctRoutingSurfaces),
];
const origins = new Set(distinctAuthRequestOrigins);
const externalProviderVariables = /^(?:RESEND_|STRIPE_|CRECY_.*(?:STRIPE|SCAN)|SUPABASE_AUTH_HOOK_SECRET)/;

/** @param {string} origin @param {string | undefined} method */
export function allowsDistinctAuthRequest(origin, method) {
  return (method === "GET" || method === "HEAD") && origins.has(origin);
}

export function distinctAuthBuildEnvironment() {
  const env = process.env;
  if (Object.entries(distinctAuthOrigins).some(([key, value]) => env[key] !== value)) {
    throw new Error("Build and run the distinct-host Auth fixture with its exact synthetic .test origins.");
  }
  const api = env.NEXT_PUBLIC_SUPABASE_URL;
  const port = Number(api?.split(":").at(-1));
  const secret = env.SUPABASE_SECRET_KEY;
  if (!api || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(api) || port < 1024 || port > 65535
    || api !== env.CRECY_E2E_SUPABASE_ORIGIN || !secret || !env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    || Object.keys(env).some((key) => externalProviderVariables.test(key) && Boolean(env[key]))) {
    throw new Error("Distinct-host Auth requires disposable Supabase credentials on 127.0.0.1 with external providers disabled.");
  }
  const revision = env.CRECY_DISTINCT_AUTH_REVISION;
  const buildId = env.CRECY_DISTINCT_AUTH_BUILD_ID;
  if (!revision || !/^[0-9a-f]{40}$/.test(revision) || !buildId || !/^[\w-]{8,80}$/.test(buildId)) {
    throw new Error("Supply the exact isolated renderer Git revision and BUILD_ID for distinct-host Auth qualification.");
  }
  return { api, secret, revision, buildId };
}

async function startRenderer() {
  const { buildId } = distinctAuthBuildEnvironment();
  if ([".env", ".env.local", ".env.production", ".env.production.local"].some(existsSync)
    || (await readFile(".next/BUILD_ID", "utf8")).trim() !== buildId) {
    throw new Error("A clean, pinned, loopback-only renderer is required.");
  }

  // In Next 16.2.10, a normal local server derives NextRequest.nextUrl from its bind address.
  // Give this isolated router the external URL of its allowlisted TLS front door instead.
  // Render the original compiled app and proxy. Never rewrite an application's response.
  const manifest = JSON.parse(await readFile(".next/required-server-files.json", "utf8"));
  process.env.NODE_ENV = "production";
  process.env.__NEXT_PRIVATE_STANDALONE_CONFIG = JSON.stringify({
    ...manifest.config,
    skipProxyUrlNormalize: true,
    experimental: { ...manifest.config.experimental, trustHostHeader: true },
  });
  const { default: nextServer } = await import("next/dist/server/lib/start-server.js");
  const { requestHandler } = await nextServer.getRequestHandlers({
    dir: process.cwd(), port: 0, isDev: false, onDevServerCleanup: undefined, quiet: true,
  });

  createServer((request, response) => {
    const host = request.headers.host;
    if (request.method === "GET" && request.url === "/_crecy_distinct_auth_ready" && host === `127.0.0.1:${distinctAuthRendererPort}`) {
      response.writeHead(204).end();
      return;
    }
    if (!host || !allowsDistinctAuthRequest(`https://${host}`, request.method)
      || request.headers["x-forwarded-host"] !== host || request.headers["x-forwarded-proto"] !== "https"
      || !request.url?.startsWith("/") || request.url.startsWith("//")) {
      response.writeHead(404).end();
      return;
    }
    void requestHandler(request, response).catch(() => {
      if (response.headersSent) response.destroy();
      else response.writeHead(500).end("Local renderer could not handle the request.");
    });
  }).listen(distinctAuthRendererPort, "127.0.0.1");
}

if (basename(process.argv[1] ?? "") === "distinct-host-auth-renderer.mjs") {
  startRenderer().catch(() => {
    process.stderr.write("Could not start the isolated distinct-host renderer. Check the pinned build and clean environment.\n");
    process.exitCode = 1;
  });
}
