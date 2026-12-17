import { chromium, expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request as rendererRequest, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { config as proxyConfig, proxy } from "../src/proxy";

const origins = {
  marketing: "https://crecy-routing.test",
  www: "https://www.crecy-routing.test",
  operator: "https://app.crecy-routing.test",
  rentals: "https://rent.crecy-routing.test",
  owner: "https://owner.crecy-routing.test",
  living: "https://crecy-living.test",
  community: "https://maple.crecy-living.test",
  vendor: "https://vendor.crecy-routing.test",
  reservedCommunity: "https://admin.crecy-living.test",
  unknown: "https://unlisted-routing.test",
};
const allowedOrigins = new Set(Object.values(origins));
const readOnly = (method: string | undefined) => method === "GET" || method === "HEAD";
const requests = ["accept", "accept-language", "rsc", "next-url", "next-router-prefetch", "next-router-state-tree"];

function boundaryResponse(outgoing: ServerResponse, original: URL, status: number, location?: string | null) {
  if (location && !allowedOrigins.has(new URL(location, original).origin)) {
    outgoing.writeHead(502, { "content-type": "text/plain" });
    outgoing.end("Redirect outside the local routing fixture");
    return false;
  }
  outgoing.statusCode = status;
  return true;
}

function forwardToRenderer(incoming: IncomingMessage, outgoing: ServerResponse, url: URL) {
  const headers: Record<string, string | string[]> = {
    host: url.host, "x-forwarded-host": url.host, "x-forwarded-proto": "https", "x-forwarded-port": "443",
  };
  for (const name of requests) {
    const value = incoming.headers[name];
    if (value) headers[name] = value;
  }
  const upstream = rendererRequest({ hostname: "127.0.0.1", port: 3243, path: url.pathname + url.search,
    method: incoming.method, headers, timeout: 10_000 }, (result) => {
    if (!boundaryResponse(outgoing, url, result.statusCode ?? 502, result.headers.location)) {
      result.resume();
      return;
    }
    for (const [name, value] of Object.entries(result.headers)) {
      if (value !== undefined && !["connection", "keep-alive", "transfer-encoding"].includes(name)) outgoing.setHeader(name, value);
    }
    result.pipe(outgoing);
  });
  upstream.on("timeout", () => upstream.destroy(new Error("Local renderer timed out")));
  upstream.on("error", () => { outgoing.statusCode = 502; outgoing.end("Local renderer unavailable"); });
  upstream.end();
}

async function routeRequest(incoming: IncomingMessage, outgoing: ServerResponse) {
  const origin = `https://${incoming.headers.host ?? ""}`;
  if (!allowedOrigins.has(origin) || !readOnly(incoming.method) || !incoming.url?.startsWith("/") || incoming.url.startsWith("//")) {
    outgoing.writeHead(404); outgoing.end();
    return;
  }
  const url = new URL(incoming.url, origin);
  if (url.origin !== origin) { outgoing.writeHead(404); outgoing.end(); return; }
  if (unstable_doesMiddlewareMatch({ config: proxyConfig, url: url.href })) {
    const result = await proxy(new NextRequest(url, { method: incoming.method, headers: { host: url.host } }));
    if (result.headers.get("x-middleware-next") !== "1") {
      if (!boundaryResponse(outgoing, url, result.status, result.headers.get("location"))) return;
      result.headers.forEach((value, name) => outgoing.setHeader(name, value));
      outgoing.end(incoming.method === "HEAD" ? undefined : Buffer.from(await result.arrayBuffer()));
      return;
    }
  }
  forwardToRenderer(incoming, outgoing, url);
}

test("real Chromium follows isolated marketing, rental, operator, owner, and Living hosts", async ({}, testInfo) => {
  const certificateDir = await mkdtemp(join(tmpdir(), "crecy-host-routing-"));
  try {
    const key = join(certificateDir, "local.key");
    const cert = join(certificateDir, "local.crt");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "1",
      "-subj", "/CN=Crecy isolated routing", "-keyout", key, "-out", cert], { stdio: "ignore", timeout: 15_000 });
    const frontDoor = createServer({ key: await readFile(key), cert: await readFile(cert) }, (incoming, outgoing) => {
      void routeRequest(incoming, outgoing).catch(() => { outgoing.statusCode = 502; outgoing.end("Local routing fixture failed"); });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        frontDoor.once("error", reject);
        frontDoor.listen(0, "127.0.0.1", resolve);
      });
      const address = frontDoor.address();
      if (!address || typeof address === "string") throw new Error("No loopback port for the routing fixture.");
      const hostRules = [...Array.from(allowedOrigins, (origin) => `MAP ${new URL(origin).hostname} 127.0.0.1:${address.port}`), "MAP * ~NOTFOUND"].join(",");
      const chromiumPath = process.env.PLAYWRIGHT_CHROMIUM_PATH;
      const browser = await chromium.launch({
        executablePath: chromiumPath && existsSync(chromiumPath) ? chromiumPath : undefined,
        args: [`--host-resolver-rules=${hostRules}`, "--disable-background-networking", "--no-proxy-server"],
      });
      try {
        const redirects: { from: string; to: string; status: number }[] = [];
        const denied: { url: string; status: number }[] = [];
        const manifests: Record<string, { name: string; theme_color: string }> = {};
        const viewports = [{ width: 1280, height: 900 }, { width: 390, height: 844 }];
        for (const viewport of viewports) {
          const context = await browser.newContext({ viewport, ignoreHTTPSErrors: true, serviceWorkers: "block" });
          await context.route("**/*", (route) => allowedOrigins.has(new URL(route.request().url()).origin)
            && readOnly(route.request().method()) ? route.continue() : route.abort());
          const page = await context.newPage();
          async function open(from: string, to = from, status?: number) {
            const landed = await page.goto(from);
            expect(landed?.status()).toBe(200);
            await expect(page).toHaveURL(to);
            const source = await landed?.request().redirectedFrom()?.response();
            if (status) {
              expect(source?.status()).toBe(status);
              expect(new URL(source!.headers().location, from).href).toBe(to);
              expect(source!.headers()["set-cookie"]).toBeUndefined();
              redirects.push({ from, to, status });
            } else expect(source).toBeUndefined();
          }
          async function identity(target: Page, theme: "os" | "owner" | "living", manifestName: string, color: string) {
            await expect(target.locator("html")).toHaveAttribute("data-crecy-surface", theme);
            const manifest = await target.evaluate(async () => {
              const result = await fetch("/manifest.webmanifest");
              if (!result.ok) throw new Error("Product manifest unavailable.");
              const { name, theme_color } = await result.json();
              return { name, theme_color };
            });
            expect(manifest).toEqual({ name: manifestName, theme_color: color });
            manifests[new URL(target.url()).hostname] = manifest;
          }

          await open(origins.marketing + "/");
          await expect(page.getByRole("heading", { name: /Rental operations, finally connected/ })).toBeVisible();
          await open(origins.operator + "/", origins.operator + "/app", 307);
          await expect(page.getByRole("heading", { name: "Command center", exact: true })).toBeVisible();
          await expect(page.getByText("Connect Supabase to activate this workspace", { exact: true })).toBeVisible();
          await identity(page, "os", "Crecy", "#3A37EB");
          await open(origins.rentals + "/?country=CA", origins.rentals + "/search?country=CA", 307);
          await expect(page.getByRole("heading", { name: /Find a rental/ })).toBeVisible();
          await expect(page.getByLabel("Country", { exact: true })).toHaveValue("CA");
          await open(origins.owner + "/", origins.owner + "/owner", 307);
          await expect(page.getByRole("heading", { name: "Owner overview", exact: true })).toBeVisible();
          await identity(page, "owner", "Crecy", "#3A37EB");
          await page.getByRole("link", { name: "Statements", exact: true }).filter({ visible: true }).click();
          await expect(page).toHaveURL(origins.owner + "/owner/statements");
          await expect(page.getByRole("heading", { name: "Statement history", exact: true })).toBeVisible();
          for (const living of [origins.living, origins.community]) {
            await open(living + "/", living + "/home", 307);
            await expect(page.getByRole("heading", { name: "Welcome home.", exact: true })).toBeVisible();
            await expect(page.getByText("Resident preview", { exact: true })).toBeVisible();
            await identity(page, "living", "Crecy Living", "#01A065");
          }
          await page.getByRole("link", { name: "Condition inspections", exact: true }).click();
          await expect(page).toHaveURL(origins.community + "/home/inspections");
          if (viewport.width === 1280) {
            await open(origins.www + "/pricing?lang=es-MX", origins.marketing + "/pricing?lang=es-MX", 308);
            await open(origins.marketing + "/search?country=CA", origins.rentals + "/search?country=CA", 307);
            await open(origins.operator + "/pricing?lang=es-MX", origins.marketing + "/pricing?lang=es-MX", 307);
            await open(origins.owner + "/signup?next=%2Fowner", origins.owner + "/login?next=%2Fowner", 307);
            await open(origins.community + "/signup?next=%2Fhome", origins.community + "/login?next=%2Fhome", 307);
            for (const url of [origins.unknown + "/", origins.reservedCommunity + "/", origins.vendor + "/",
              origins.owner + "/settings/billing", origins.operator + "/api/v1/enterprise-assessments",
              origins.marketing + "/api/v1/rental-applications/status"]) {
              const blocked = await page.goto(url);
              expect(blocked?.status()).toBe(404);
              expect(blocked?.headers()["cache-control"]).toBe("private, no-store");
              expect(blocked?.headers()["set-cookie"]).toBeUndefined();
              expect(await blocked?.text()).toBe("Not Found");
              denied.push({ url, status: 404 });
            }
          } else {
            expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
          }
          expect(await context.cookies()).toEqual([]);
          await context.close();
        }
        await testInfo.attach("distinct-host-loopback-readback", { contentType: "application/json",
          body: JSON.stringify({ redirects, denied, manifests, viewports, transport: "loopback TLS using the application proxy and local preview renderer" }, null, 2) });
      } finally {
        await browser.close();
      }
    } finally {
      frontDoor.closeAllConnections();
      await new Promise<void>((resolve) => frontDoor.close(() => resolve()));
    }
  } finally {
    await rm(certificateDir, { recursive: true, force: true });
  }
});
