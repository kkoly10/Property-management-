import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowsDistinctAuthRequest, distinctAuthBuildEnvironment, distinctAuthOrigins, distinctAuthRendererPort } from "./distinct-host-auth-renderer.mjs";

export const distinctAuthSurfaces = {
  operator: { origin: distinctAuthOrigins.NEXT_PUBLIC_SITE_URL, home: "/app", emailVariable: "E2E_EMAIL", chrome: "os" },
  owner: { origin: distinctAuthOrigins.NEXT_PUBLIC_OWNER_ORIGIN, home: "/owner", emailVariable: "E2E_OWNER_EMAIL", chrome: "owner" },
  resident: { origin: `https://${distinctAuthOrigins.NEXT_PUBLIC_LIVING_ROOT_DOMAIN}`, home: "/home", emailVariable: "E2E_RESIDENT_EMAIL", chrome: "living" },
} as const;

const allowed = new Set<string>(Object.values(distinctAuthSurfaces).map(({ origin }) => origin));
const forwarding = ["accept", "accept-language", "cookie", "rsc", "next-url", "next-router-prefetch", "next-router-state-tree"];

export function distinctAuthEnvironment() {
  const environment = distinctAuthBuildEnvironment();
  const fixtureEmails = Object.values(distinctAuthSurfaces).map(({ emailVariable }) => process.env[emailVariable] ?? "");
  if (new Set(fixtureEmails).size !== 3 || fixtureEmails.some((email) => !/^[\w.+-]+@example\.invalid$/.test(email))) {
    throw new Error("Use the three distinct confirmed example.invalid identities from the local connected fixture.");
  }
  return environment;
}

function canFollow(location: string, request: URL) {
  try {
    const destination = new URL(location, request);
    return allowed.has(destination.origin) && !destination.username && !destination.password;
  } catch {
    return false;
  }
}

function fromRenderer(incoming: IncomingMessage, outgoing: ServerResponse) {
  const origin = `https://${incoming.headers.host ?? ""}`;
  if (!allowsDistinctAuthRequest(origin, incoming.method) || !incoming.url?.startsWith("/") || incoming.url.startsWith("//")) {
    outgoing.writeHead(404).end();
    return;
  }
  const url = new URL(incoming.url, origin);
  if (url.origin !== origin) { outgoing.writeHead(404).end(); return; }

  const headers: Record<string, string | string[]> = {
    host: url.host, "x-forwarded-host": url.host, "x-forwarded-proto": "https", "x-forwarded-port": "443",
  };
  for (const name of forwarding) {
    const value = incoming.headers[name];
    if (value !== undefined) headers[name] = value;
  }
  // The compiled renderer owns both proxy and route handling. The TLS adapter never mints a
  // session, rewrites a redirect, or joins separate Set-Cookie values into one header.
  const upstream = request({ hostname: "127.0.0.1", port: distinctAuthRendererPort, method: incoming.method,
    path: url.pathname + url.search, headers, timeout: 15_000 }, (response) => {
    if (response.headers.location && !canFollow(response.headers.location, url)) {
      response.resume();
      outgoing.writeHead(502).end("Renderer returned a redirect outside the isolated HTTPS fixture.");
      return;
    }
    outgoing.statusCode = response.statusCode ?? 502;
    for (const [name, value] of Object.entries(response.headers)) {
      if (value !== undefined && !["connection", "keep-alive", "transfer-encoding"].includes(name)) outgoing.setHeader(name, value);
    }
    response.pipe(outgoing);
  });
  upstream.on("timeout", () => upstream.destroy());
  upstream.on("error", () => {
    if (outgoing.headersSent) outgoing.destroy();
    else outgoing.writeHead(502).end("Local renderer unavailable.");
  });
  upstream.end();
}

export async function withDistinctAuthTls<T>(run: (chromiumArgs: string[]) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), "crecy-distinct-auth-tls-"));
  try {
    const key = join(dir, "tls.key");
    const cert = join(dir, "tls.crt");
    const hosts = Array.from(allowed, (origin) => new URL(origin).hostname);
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-sha256", "-nodes", "-days", "1",
      "-subj", "/CN=Crecy isolated Auth", "-addext", `subjectAltName=${hosts.map((host) => `DNS:${host}`).join(",")}`,
      "-keyout", key, "-out", cert], { stdio: "ignore", timeout: 15_000 });
    const certificate = await readFile(cert);
    const publicKey = new X509Certificate(certificate).publicKey.export({ type: "spki", format: "der" });
    const spki = createHash("sha256").update(publicKey).digest("base64");
    const server = createServer({ key: await readFile(key), cert: certificate }, fromRenderer);
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
      });
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Local TLS fixture did not open a loopback port.");
      const rules = [...hosts.map((host) => `MAP ${host} 127.0.0.1:${address.port}`), "MAP * ~NOTFOUND"].join(",");
      return await run([`--host-resolver-rules=${rules}`, `--ignore-certificate-errors-spki-list=${spki}`, "--disable-background-networking", "--no-proxy-server"]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
