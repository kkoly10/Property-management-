import { beforeEach, expect, it, vi } from "vitest";
import { getOperatorOwnerStatementContext, getOperatorOwnerStatementWorkspace } from "./owner-statements";

const { config, rpc } = vi.hoisted(() => ({ config: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: config }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

const id = (number: number) => `90000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const organizationId = id(1);
const ownerEntityId = id(2);
const propertyId = id(3);
const accountingBookId = id(4);
const returned = { organizationId, ownerEntityId, propertyId, accountingBookId, ownerName: "Fixture owner",
  propertyName: "Fixture court", currencyCode: "USD", ownerPayableMinor: 42475,
  settlementOnly: true, settlementVerificationRequired: true, latestStatement: null,
  remittances: [], evidenceDocuments: [{ documentId: id(5), title: "Fixture evidence", originalFilename: "fixture.pdf" }] };

beforeEach(() => { config.mockReset().mockReturnValue({}); rpc.mockReset(); });

it("requests one owner and property and keeps the returned book and settlement mode", async () => {
  rpc.mockResolvedValueOnce({ data: returned, error: null });
  await expect(getOperatorOwnerStatementContext(organizationId, ownerEntityId, propertyId))
    .resolves.toMatchObject({ mode: "ready", owner: returned });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operator_owner_statement_context", {
    p_organization_id: organizationId, p_owner_entity_id: ownerEntityId, p_property_id: propertyId,
  });
});

it("refuses an unrelated or missing exact result without falling back to the workspace", async () => {
  rpc.mockResolvedValueOnce({ data: { ...returned, propertyId: id(9) }, error: null })
    .mockResolvedValueOnce({ data: null, error: null });
  await expect(getOperatorOwnerStatementContext(organizationId, ownerEntityId, propertyId)).resolves.toEqual({ mode: "ready" });
  await expect(getOperatorOwnerStatementContext(organizationId, ownerEntityId, propertyId)).resolves.toEqual({ mode: "ready" });
  await expect(getOperatorOwnerStatementContext(organizationId, ownerEntityId, undefined)).resolves.toEqual({ mode: "ready" });
  expect(rpc).toHaveBeenCalledTimes(2);
});

it("preserves the exact demo detail without contacting Supabase", async () => {
  config.mockReturnValue(null);
  const { owners: [demo] } = await getOperatorOwnerStatementWorkspace(null);
  await expect(getOperatorOwnerStatementContext(null, demo.ownerEntityId, demo.propertyId)).resolves.toEqual({ mode: "setup", owner: demo });
  await expect(getOperatorOwnerStatementContext(null, demo.ownerEntityId, propertyId)).resolves.toMatchObject({ mode: "setup", owner: undefined });
  expect(rpc).not.toHaveBeenCalled();
});
