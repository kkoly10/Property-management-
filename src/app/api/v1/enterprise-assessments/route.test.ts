import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));

import { POST } from "./route";

const secret = "assessment-test-secret-that-is-at-least-32-characters-long";
const email = "assessment@example.invalid";
const source = "203.0.113.9";
const reference = "8ff21753-5568-45f7-858c-259bb825f677";

function submission(body: string | ReadableStream<Uint8Array>, expectedLength?: number) {
  const headers = new Headers({
    "Content-Type": "application/json",
    "Idempotency-Key": "60e1321b-42a9-45e6-9bb8-eeb2e5e1de90",
    "X-Forwarded-For": source,
  });
  if (expectedLength !== undefined) headers.set("Content-Length", String(expectedLength));
  const options: RequestInit & { duplex: "half" } = { method: "POST", body, headers, duplex: "half" };
  return new Request("https://crecyos.com/api/v1/enterprise-assessments", options);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("RENTAL_INQUIRY_RATE_LIMIT_SECRET", secret);
  rpc.mockResolvedValue({ data: { reference, receivedAt: "2026-12-04T00:00:00Z" }, error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe("enterprise assessment request boundary", () => {
  it("uses contact and source budgets distinct from a signup by the same requester", async () => {
    const result = await POST(submission(JSON.stringify({
      companyName: "Example Enterprise", contactName: "Example Contact", contactEmail: email,
      regions: ["US"], unitRange: "500_to_999", propertyRange: "10_to_49",
      currentSystem: "property_software", needs: ["migration"],
    })));
    expect(result.status).toBe(201);
    expect((await result.json()).reference).toBe(reference);

    const contactHash = createHmac("sha256", secret).update(`enterprise-assessment:email:${email}`).digest("hex");
    const sourceHash = createHmac("sha256", secret).update(`enterprise-assessment:ip:${source}`).digest("hex");
    expect(rpc).toHaveBeenCalledWith("submit_enterprise_assessment", expect.objectContaining({
      p_contact_rate_key: contactHash, p_source_rate_key: sourceHash,
    }));
    expect(contactHash).not.toBe(createHash("sha256").update(`email:${email}`).digest("hex"));
    expect(sourceHash).not.toBe(createHash("sha256").update(`ip:${source}`).digest("hex"));
  });

  it.each([undefined, 12])("caps a streamed body regardless of its declared length (%s)", async (length) => {
    const payload = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(4032));
        controller.enqueue(new Uint8Array(65));
        controller.close();
      },
    });
    const result = await POST(submission(payload, length));
    expect(result.status).toBe(413);
    expect(rpc).not.toHaveBeenCalled();
  });
});
