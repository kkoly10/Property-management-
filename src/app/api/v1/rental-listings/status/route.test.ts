import { beforeEach, expect, it, vi } from "vitest";
import {
  rentalListingPublishActorHeader, rentalListingPublishReceiptHeader, rentalListingPublishRejectionHeader,
} from "@/lib/validation/rental-listing";
import { GET, POST } from "./route";

const mocks = vi.hoisted(() => ({ context: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), readPublication: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: mocks.context }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }) }));
vi.mock("@/lib/data/rental-listings", () => ({ getRentalListingPublicationState: mocks.readPublication }));

const id = (value: number) => `99000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const organizationId = id(1), unitId = id(2), listingId = id(3), publicId = id(4), actorId = id(5);
const path = "https://app.crecyos.com/api/v1/rental-listings/status";
const operationKey = "original-publish-attempt";
const receipt = { listingId, publicId, status: "published", visibility: "unlisted", version: 4 };

function write(status: "published" | "paused" = "published", expectedActorId?: string) {
  return POST(new Request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json", "idempotency-key": operationKey,
      ...(expectedActorId === undefined ? {} : { [rentalListingPublishActorHeader]: expectedActorId }),
    },
    body: JSON.stringify({ organizationId, listingId, status, expectedVersion: 3 }),
  }));
}

function read(expectedActorId?: string) {
  const query = new URLSearchParams({ organizationId, unitId, listingId });
  return GET(new Request(`${path}?${query}`, {
    headers: expectedActorId === undefined ? {} : { [rentalListingPublishActorHeader]: expectedActorId },
  }));
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.context.mockResolvedValue({ state: "active", active: { organizationId } });
  mocks.getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
  mocks.rpc.mockResolvedValue({ data: receipt, error: null });
});

it("returns the original publish receipt and reads the exact current paused listing separately", async () => {
  const writeResponse = await write("published", actorId);
  expect(writeResponse.status).toBe(200);
  expect(writeResponse.headers.get(rentalListingPublishReceiptHeader)).toBe(operationKey);
  expect(await writeResponse.json()).toEqual(receipt);
  expect(mocks.rpc).toHaveBeenCalledWith("set_rental_listing_status", {
    p_organization_id: organizationId, p_listing_id: listingId, p_expected_version: 3,
    p_status: "published", p_idempotency_key: operationKey,
  });

  const current = { ...receipt, status: "paused", version: 5, availableOn: "2026-12-31" };
  mocks.readPublication.mockResolvedValue({ mode: "ready", listing: current });
  const readResponse = await read(actorId);
  expect(readResponse.status).toBe(200);
  expect(readResponse.headers.get("cache-control")).toBe("private, no-store");
  expect(await readResponse.json()).toEqual(current);
  expect(mocks.readPublication).toHaveBeenCalledWith({ organizationId, unitId, listingId, actorId });
  expect(mocks.rpc).toHaveBeenCalledTimes(1);
});

it("rejects a changed publication actor or workspace before the write command", async () => {
  const changedActor = await write("published", id(6));
  expect(changedActor.status).toBe(401);
  expect(changedActor.headers.get(rentalListingPublishRejectionHeader)).toBe("true");
  expect(await changedActor.json()).toEqual({ error: "Sign in as the original operator to finish publishing this listing." });

  mocks.context.mockResolvedValue({ state: "active", active: { organizationId: id(7) } });
  const changedWorkspace = await write("published", actorId);
  expect(changedWorkspace.status).toBe(403);
  expect(changedWorkspace.headers.get(rentalListingPublishRejectionHeader)).toBe("true");
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it("withholds confirmation for a receipt from another listing or unexpected version", async () => {
  for (const data of [{ ...receipt, listingId: id(8) }, { ...receipt, version: 5 }]) {
    mocks.rpc.mockResolvedValueOnce({ data, error: null });
    const response = await write("published", actorId);
    expect(response.status).toBe(502);
    expect(response.headers.has(rentalListingPublishReceiptHeader)).toBe(false);
    expect(response.headers.has(rentalListingPublishRejectionHeader)).toBe(false);
  }
});

it("preserves unbound publication and ordinary pause responses", async () => {
  expect((await write()).headers.has(rentalListingPublishReceiptHeader)).toBe(false);
  const paused = { ...receipt, status: "paused" };
  mocks.rpc.mockResolvedValue({ data: paused, error: null });
  const response = await write("paused", id(6));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual(paused);
  expect(mocks.rpc).toHaveBeenLastCalledWith("set_rental_listing_status", expect.objectContaining({ p_status: "paused" }));
});

it("fails closed when the read target or its current state is unavailable", async () => {
  expect((await read()).status).toBe(400);
  expect(mocks.readPublication).not.toHaveBeenCalled();

  mocks.readPublication.mockResolvedValueOnce({ mode: "unavailable" }).mockResolvedValueOnce({ mode: "error" });
  expect((await read(actorId)).status).toBe(404);
  expect((await read(actorId)).status).toBe(503);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
