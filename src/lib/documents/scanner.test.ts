import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCAN_RELAY_TIMEOUT_MS } from "@/lib/runtime/budget";
import {
  MAXIMUM_SCANNABLE_BYTES,
  getCloudmersiveScannerConfig,
  getDocumentScanRelayConfig,
  getDocumentScanner,
  readCloudmersiveVerdict,
  readScanVerdict,
  type DocumentObjectSource,
} from "./scanner";

const target = {
  documentScanJobId: "11111111-1111-4111-8111-111111111111",
  storageBucket: "private-documents",
  storagePath: "organizations/o/property/p/lease.pdf",
};

function sourceOf(bytes: Buffer | null, error: string | null = null): DocumentObjectSource {
  return { download: async () => ({ bytes, error }) };
}

function relayResponse(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe("getDocumentScanRelayConfig", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("refuses a placeholder, a non-https endpoint, and a short secret", () => {
    process.env.CRECY_DOCUMENT_SCAN_RELAY_URL = "https://replace_me.example.com/scan";
    process.env.CRECY_DOCUMENT_SCAN_RELAY_SECRET = "0123456789abcdef0123456789abcdef";
    expect(getDocumentScanRelayConfig()).toBeNull();

    process.env.CRECY_DOCUMENT_SCAN_RELAY_URL = "http://scanner.internal/scan";
    expect(getDocumentScanRelayConfig()).toBeNull();

    process.env.CRECY_DOCUMENT_SCAN_RELAY_URL = "https://scanner.example.com/scan";
    process.env.CRECY_DOCUMENT_SCAN_RELAY_SECRET = "tooshort";
    expect(getDocumentScanRelayConfig()).toBeNull();

    process.env.CRECY_DOCUMENT_SCAN_RELAY_SECRET = "0123456789abcdef0123456789abcdef";
    expect(getDocumentScanRelayConfig()).toEqual({
      url: "https://scanner.example.com/scan",
      secret: "0123456789abcdef0123456789abcdef",
    });
  });

  it("returns no scanner at all when nothing is configured, so the route can report 503", () => {
    delete process.env.CRECY_DOCUMENT_SCAN_RELAY_URL;
    delete process.env.CRECY_DOCUMENT_SCAN_RELAY_SECRET;
    expect(getDocumentScanner()).toBeNull();
  });
});

describe("readScanVerdict", () => {
  it("accepts only the two words that are actually verdicts", () => {
    expect(readScanVerdict({ verdict: "clean" })).toEqual({ verdict: "clean", reference: null });
    expect(readScanVerdict({ verdict: "infected", reference: " eicar-test " })).toEqual({
      verdict: "infected",
      reference: "eicar-test",
    });
  });

  it("treats anything ambiguous as NOT a verdict, so it can never release a document", () => {
    // Each of these would be a catastrophic "clean" if the reader were permissive.
    expect(readScanVerdict(null)).toBeNull();
    expect(readScanVerdict("clean")).toBeNull();
    expect(readScanVerdict({})).toBeNull();
    expect(readScanVerdict({ verdict: "CLEAN" })).toBeNull();
    expect(readScanVerdict({ verdict: "ok" })).toBeNull();
    expect(readScanVerdict({ verdict: true })).toBeNull();
    expect(readScanVerdict({ status: "clean" })).toBeNull();
  });

  it("bounds the provider reference", () => {
    expect(readScanVerdict({ verdict: "clean", reference: "x".repeat(500) })?.reference).toHaveLength(200);
  });
});

describe("getDocumentScanner().scan", () => {
  const saved = { ...process.env };
  beforeEach(() => {
    process.env.CRECY_DOCUMENT_SCAN_RELAY_URL = "https://scanner.example.com/scan";
    process.env.CRECY_DOCUMENT_SCAN_RELAY_SECRET = "0123456789abcdef0123456789abcdef";
  });
  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
  });

  it("computes the observed digest from the bytes it actually downloaded", async () => {
    const bytes = Buffer.from("a signed lease");
    vi.stubGlobal("fetch", vi.fn(async () => relayResponse(200, { verdict: "clean", reference: "scan-1" })));
    const result = await getDocumentScanner()!.scan(target, sourceOf(bytes));
    expect(result).toEqual({
      ok: true,
      verdict: "clean",
      observedSha256Hex: createHash("sha256").update(bytes).digest("hex"),
      providerCode: "relay",
      providerReference: "scan-1",
    });
  });

  it("sends the object under the job's own idempotency key and never leaks the secret into the body", async () => {
    const fetchMock = vi.fn(async () => relayResponse(200, { verdict: "infected" }));
    vi.stubGlobal("fetch", fetchMock);
    await getDocumentScanner()!.scan(target, sourceOf(Buffer.from("x")));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://scanner.example.com/scan");
    expect((init.headers as Record<string, string>)["idempotency-key"]).toBe(target.documentScanJobId);
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer 0123456789abcdef0123456789abcdef");
    expect(String(init.body)).not.toContain("0123456789abcdef");
  });

  it("reports an unreadable object as a retryable failure rather than a verdict", async () => {
    vi.stubGlobal("fetch", vi.fn());
    expect(await getDocumentScanner()!.scan(target, sourceOf(null, "not found"))).toEqual({
      ok: false,
      errorCode: "OBJECT_UNREADABLE",
      retryable: true,
    });
  });

  it("refuses an object too large to stream, non-retryably", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const huge = Buffer.alloc(MAXIMUM_SCANNABLE_BYTES + 1);
    expect(await getDocumentScanner()!.scan(target, sourceOf(huge))).toEqual({
      ok: false,
      errorCode: "OBJECT_TOO_LARGE_TO_SCAN",
      retryable: false,
    });
  });

  it("treats an unreadable relay body as a failed attempt, never as clean", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => relayResponse(200, { status: "no threats" })));
    expect(await getDocumentScanner()!.scan(target, sourceOf(Buffer.from("x")))).toEqual({
      ok: false,
      errorCode: "UNREADABLE_SCAN_VERDICT",
      retryable: true,
    });
  });

  it("keeps our own misconfiguration retryable so one bad secret cannot dead-letter the queue", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => relayResponse(401, null)));
    expect(await getDocumentScanner()!.scan(target, sourceOf(Buffer.from("x")))).toEqual({
      ok: false,
      errorCode: "RELAY_HTTP_401",
      retryable: true,
    });
  });

  it("does not retry a relay rejection of this specific object", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => relayResponse(413, null)));
    expect(await getDocumentScanner()!.scan(target, sourceOf(Buffer.from("x")))).toEqual({
      ok: false,
      errorCode: "RELAY_HTTP_413",
      retryable: false,
    });
  });

  it("reports a timeout and an unreachable scanner as retryable, not as clean", async () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    vi.stubGlobal("fetch", vi.fn(async () => { throw abort; }));
    expect(await getDocumentScanner()!.scan(target, sourceOf(Buffer.from("x")))).toEqual({
      ok: false,
      errorCode: "SCANNER_TIMEOUT",
      retryable: true,
    });
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("ECONNREFUSED"); }));
    expect(await getDocumentScanner()!.scan(target, sourceOf(Buffer.from("x")))).toEqual({
      ok: false,
      errorCode: "SCANNER_UNREACHABLE",
      retryable: true,
    });
  });
});

describe("Cloudmersive scanner adapter", () => {
  const saved = { ...process.env };

  beforeEach(() => {
    delete process.env.CRECY_DOCUMENT_SCAN_RELAY_URL;
    delete process.env.CRECY_DOCUMENT_SCAN_RELAY_SECRET;
    process.env.CLOUDMERSIVE_API_KEY = "cloudmersive-test-key-0123456789abcdef";
    delete process.env.CRECY_CLOUDMERSIVE_SCAN_URL;
  });

  afterEach(() => {
    process.env = { ...saved };
    vi.unstubAllGlobals();
  });

  it("requires a real HTTPS key and prefers no provider when the key is missing", () => {
    expect(getCloudmersiveScannerConfig()).toEqual({
      url: "https://api.cloudmersive.com/virus/scan/file",
      apiKey: "cloudmersive-test-key-0123456789abcdef",
    });
    delete process.env.CLOUDMERSIVE_API_KEY;
    expect(getCloudmersiveScannerConfig()).toBeNull();
    expect(getDocumentScanner()).toBeNull();
  });

  it("accepts only an explicit CleanResult boolean", () => {
    expect(readCloudmersiveVerdict({ CleanResult: true })).toBe("clean");
    expect(readCloudmersiveVerdict({ CleanResult: false })).toBe("infected");
    expect(readCloudmersiveVerdict({ CleanResult: "true" })).toBeNull();
    expect(readCloudmersiveVerdict({})).toBeNull();
  });

  it("binds a clean verdict to the bytes downloaded from private storage", async () => {
    const bytes = Buffer.from("signed lease bytes");
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect((init?.headers as Record<string, string>).Apikey).toBe("cloudmersive-test-key-0123456789abcdef");
      expect(init?.body).toBeInstanceOf(FormData);
      return relayResponse(200, { CleanResult: true });
    });
    vi.stubGlobal("fetch", fetchMock);

    const scanner = getDocumentScanner();
    expect(scanner?.providerCode).toBe("cloudmersive");
    await expect(scanner!.scan(target, sourceOf(bytes))).resolves.toEqual({
      ok: true,
      verdict: "clean",
      observedSha256Hex: createHash("sha256").update(bytes).digest("hex"),
      providerCode: "cloudmersive",
      providerReference: null,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.cloudmersive.com/virus/scan/file",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("treats an infected verdict as infected and ambiguous JSON as a failed attempt", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => relayResponse(200, { CleanResult: false })));
    await expect(getDocumentScanner()!.scan(target, sourceOf(Buffer.from("eicar")))).resolves.toMatchObject({
      ok: true,
      verdict: "infected",
      providerCode: "cloudmersive",
    });

    vi.stubGlobal("fetch", vi.fn(async () => relayResponse(200, { CleanResult: "unknown" })));
    await expect(getDocumentScanner()!.scan(target, sourceOf(Buffer.from("x")))).resolves.toEqual({
      ok: false,
      errorCode: "UNREADABLE_SCAN_VERDICT",
      retryable: true,
    });
  });
});

describe("scanner verdict response deadlines", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it.each(["relay", "cloudmersive"])("distinguishes a stalled %s verdict body from malformed JSON", async (provider) => {
    const url = `https://${provider}.example.invalid/scan`;
    vi.stubEnv("CRECY_DOCUMENT_SCAN_RELAY_URL", provider === "relay" ? url : "");
    vi.stubEnv("CRECY_DOCUMENT_SCAN_RELAY_SECRET", "synthetic-scanner-relay-secret");
    vi.stubEnv("CLOUDMERSIVE_API_KEY", provider === "cloudmersive" ? "synthetic-cloudmersive-scan-key" : "");
    vi.stubEnv("CRECY_CLOUDMERSIVE_SCAN_URL", url);
    const fetch = vi.fn(async (destination: string, request: RequestInit) => {
      expect(destination).toBe(url);
      expect(request.method).toBe("POST");
      return new Response("invalid JSON", { status: 200 });
    });
    fetch.mockImplementationOnce(async (destination, request) => {
      expect(destination).toBe(url);
      const signal = request.signal;
      if (!signal) throw new Error("Missing scanner deadline signal.");
      const body = new ReadableStream({ start(stream) {
        signal.addEventListener("abort", () => stream.error(signal.reason), { once: true });
      } });
      return new Response(body, { status: 200 });
    });
    vi.stubGlobal("fetch", fetch);
    vi.useFakeTimers();

    const scanner = getDocumentScanner();
    expect(scanner?.providerCode).toBe(provider);
    const source = sourceOf(Buffer.from("synthetic scan evidence"));
    const stalled = scanner!.scan(target, source);
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(SCAN_RELAY_TIMEOUT_MS);
    await expect(stalled).resolves.toEqual({ ok: false, errorCode: "SCANNER_TIMEOUT", retryable: true });
    await expect(scanner!.scan(target, source)).resolves.toEqual({ ok: false, errorCode: "UNREADABLE_SCAN_VERDICT", retryable: true });
  });
});
