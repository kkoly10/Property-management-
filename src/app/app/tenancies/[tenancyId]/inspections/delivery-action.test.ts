import { beforeEach, expect, it, vi } from "vitest";
import { attachInspectionEvidence, createInspectionRepair, shareInspectionDepositNotice } from "./delivery-action";

const { getOrganization, getUser, rpc, revalidate } = vi.hoisted(() => ({
  getOrganization: vi.fn(), getUser: vi.fn(), rpc: vi.fn(), revalidate: vi.fn(),
}));
vi.mock("@/lib/organization/context", () => ({ getOrganizationContext: getOrganization }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser }, rpc }) }));
vi.mock("next/cache", () => ({ revalidatePath: revalidate }));

const organizationId = "10000000-0000-4000-8000-000000000001";
const tenancyId = "20000000-0000-4000-8000-000000000002";
const inspectionId = "30000000-0000-4000-8000-000000000003";
const actorId = "40000000-0000-4000-8000-000000000004";
const documentId = "50000000-0000-4000-8000-000000000005";
const versionId = "60000000-0000-4000-8000-000000000006";
const input = { organizationId, tenancyId, inspectionId, versionId, expectedActorId: actorId };
const scope = { p_organization_id: organizationId, p_tenancy_id: tenancyId, p_inspection_id: inspectionId };
const linked = { documentId, versionId, title: "Original inspection photo", version: 1, available: true };
const form = () => {
  const fields = new FormData();
  for (const [name, value] of Object.entries(input)) fields.set(name, value);
  return fields;
};

beforeEach(() => {
  vi.resetAllMocks();
  getOrganization.mockResolvedValue({ state: "active", active: { organizationId } });
  getUser.mockResolvedValue({ data: { user: { id: actorId } }, error: null });
});

it("confirms the exact scoped link after normal attachment or an already-finalized exact replay", async () => {
  rpc.mockImplementation(async (procedure) => ({ error: null, data: procedure === "get_condition_inspection_evidence"
    ? { canAttach: false, attached: [linked], choices: [] } : null }));
  const attempt = form();
  expect(await attachInspectionEvidence(attempt)).toEqual({ status: "success", receipt: input });
  expect(await attachInspectionEvidence(attempt)).toEqual({ status: "success", receipt: input });
  const calls = [
    ["attach_condition_inspection_evidence", { ...scope, p_version_id: versionId }],
    ["get_condition_inspection_evidence", scope],
  ];
  expect(rpc.mock.calls).toEqual([...calls, ...calls]);
  const path = `/app/tenancies/${tenancyId}/inspections`;
  expect(revalidate.mock.calls).toEqual([[path], [path]]);
  expect(revalidate.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[1]);
  expect(revalidate.mock.invocationCallOrder[1]).toBeGreaterThan(rpc.mock.invocationCallOrder[3]);
});

it("does not call the attachment for a changed workspace or different signed-in operator", async () => {
  getOrganization.mockResolvedValueOnce({ state: "active", active: { organizationId: tenancyId } });
  expect(await attachInspectionEvidence(form())).toMatchObject({ status: "error", message: expect.stringContaining("workspace changed") });
  expect(getUser).not.toHaveBeenCalled();
  getUser.mockResolvedValueOnce({ data: { user: { id: documentId } }, error: null });
  expect(await attachInspectionEvidence(form())).toMatchObject({ status: "error", message: expect.stringContaining("original operator") });
  expect(rpc).not.toHaveBeenCalled();
  expect(revalidate).not.toHaveBeenCalled();
});

it.each([
  { code: "42501", message: "INSPECTION_EVIDENCE_DENIED" },
  { code: "P0002", message: "INSPECTION_EVIDENCE_UNAVAILABLE" },
  { code: "23514", message: "INSPECTION_FINALIZED" },
  { code: "23514", message: "INSPECTION_EVIDENCE_LIMIT" },
])("keeps the existing definite write refusal for $message", async (error) => {
  rpc.mockResolvedValueOnce({ data: null, error });
  expect(await attachInspectionEvidence(form())).toMatchObject({ status: "error", message: expect.any(String) });
  expect(rpc).toHaveBeenCalledOnce();
  expect(revalidate).not.toHaveBeenCalled();
});

it.each([
  null,
  { canAttach: true, attached: [], choices: [linked] },
  { canAttach: false, attached: [{ ...linked, versionId: documentId }], choices: [] },
])("withholds confirmation when the read lacks the exact linked version %j", async (data) => {
  rpc.mockResolvedValueOnce({ error: null, data: null }).mockResolvedValueOnce({ error: null, data });
  expect(await attachInspectionEvidence(form())).toEqual({ status: "uncertain" });
  expect(revalidate).not.toHaveBeenCalled();
});

it("treats loss of the command or the scoped persisted read as uncertain", async () => {
  rpc.mockRejectedValueOnce(new TypeError("Disconnected"));
  expect(await attachInspectionEvidence(form())).toEqual({ status: "uncertain" });
  rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: null, error: { code: "P0002" } });
  expect(await attachInspectionEvidence(form())).toEqual({ status: "uncertain" });
  expect(revalidate).not.toHaveBeenCalled();
});

const requestId = "a0000000-0000-4000-8000-000000000010";
const title = "Repair the window latch";
const description = "Replace the latch and check that the window closes.";
const repair = { organizationId, tenancyId, inspectionId, expectedActorId: actorId, itemIndex: 1, title, description };
const repairLink = { requestId, itemIndex: repair.itemIndex, reference: "MR-123" };

function repairForm(index = "1") {
  const fields = new FormData();
  for (const [name, value] of Object.entries({ ...repair, itemIndex: index, title: ` ${title} `, description: ` ${description} ` })) {
    fields.set(name, value);
  }
  return fields;
}

it("checks the exact existing link after repair creation and replay, then revalidates the ordinary routes", async () => {
  rpc.mockImplementation(async (procedure) => ({
    error: null, data: procedure === "list_condition_inspection_repairs" ? [repairLink] : requestId,
  }));
  const attempt = repairForm();
  const expected = { status: "success", receipt: { ...repair, requestId } };
  expect(await createInspectionRepair(attempt)).toEqual(expected);
  expect(await createInspectionRepair(attempt)).toEqual(expected);
  const calls = [
    ["create_condition_inspection_repair", { ...scope, p_item_index: 1, p_title: title, p_description: description }],
    ["list_condition_inspection_repairs", scope],
  ];
  expect(rpc.mock.calls).toEqual([...calls, ...calls]);
  const paths = [[`/app/tenancies/${tenancyId}/inspections`], ["/app/maintenance"]];
  expect(revalidate.mock.calls).toEqual([...paths, ...paths]);
  expect(revalidate.mock.invocationCallOrder[0]).toBeGreaterThan(rpc.mock.invocationCallOrder[1]);
});

it("stops invalid finding, changed workspace or changed operator before the repair command", async () => {
  expect(await createInspectionRepair(repairForm("30"))).toMatchObject({ status: "error" });
  expect(getOrganization).not.toHaveBeenCalled();
  getOrganization.mockResolvedValueOnce({ state: "active", active: { organizationId: tenancyId } });
  expect(await createInspectionRepair(repairForm())).toMatchObject({ status: "error", message: expect.stringContaining("workspace changed") });
  expect(getUser).not.toHaveBeenCalled();
  getUser.mockResolvedValueOnce({ data: { user: { id: documentId } }, error: null });
  expect(await createInspectionRepair(repairForm())).toMatchObject({ status: "error", message: expect.stringContaining("original operator") });
  expect(rpc).not.toHaveBeenCalled();
  expect(revalidate).not.toHaveBeenCalled();
});

it.each([
  { code: "42501", message: "ORGANIZATION_SCOPE_DENIED" },
  { code: "P0002", message: "INSPECTION_NOT_FOUND" },
  { code: "22023", message: "INSPECTION_REPAIR_INVALID" },
  { code: "23505", message: "INSPECTION_REPAIR_ALREADY_CREATED" },
  { code: "23514", message: "INSPECTION_UNIT_UNAVAILABLE" },
])("returns the existing business refusal for $message", async (error) => {
  rpc.mockResolvedValueOnce({ data: null, error });
  expect(await createInspectionRepair(repairForm())).toMatchObject({ status: "error", message:
    error.code === "23505" ? expect.stringContaining("already has a maintenance request") : expect.any(String) });
  expect(rpc).toHaveBeenCalledOnce();
  expect(revalidate).not.toHaveBeenCalled();
});

it("keeps invalid receipts, a missing exact link and dropped reads or writes uncertain", async () => {
  rpc.mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce({ data: "not-a-uuid", error: null })
    .mockResolvedValueOnce({ data: null, error: { code: "PGRST000" } })
    .mockResolvedValueOnce({ data: requestId, error: null })
    .mockResolvedValueOnce({ data: [{ ...repairLink, itemIndex: 2 }, { ...repairLink, requestId: versionId }], error: null })
    .mockResolvedValueOnce({ data: requestId, error: null })
    .mockResolvedValueOnce({ data: null, error: { code: "P0002" } });
  for (let i = 0; i < 5; i++) {
    expect(await createInspectionRepair(repairForm())).toEqual({ status: "uncertain" });
  }
  expect(revalidate).not.toHaveBeenCalled();
});

const deliveryId = "70000000-0000-4000-8000-000000000007";
const entryId = "80000000-0000-4000-8000-000000000008";
const noticeId = "90000000-0000-4000-8000-000000000009";
const explanation = "Corrects the previous deduction.";
const notice = { organizationId, tenancyId, inspectionId, expectedActorId: actorId, deliveryId, entryId, explanation };

function noticeForm() {
  const fields = new FormData();
  for (const [name, value] of Object.entries({ ...notice, explanation: `  ${explanation}  ` })) fields.set(name, value);
  return fields;
}

it("returns the same scoped receipt with the canonical notice ID on exact replay", async () => {
  rpc.mockResolvedValue({ data: noticeId, error: null });
  const form = noticeForm();
  const expected = { status: "success", receipt: { ...notice, noticeId } };
  expect(await shareInspectionDepositNotice(form)).toEqual(expected);
  expect(await shareInspectionDepositNotice(form)).toEqual(expected);
  const invocation = ["share_inspection_deposit_notice", { ...scope,
    p_delivery_id: deliveryId, p_entry_id: entryId, p_explanation: explanation }];
  expect(rpc.mock.calls).toEqual([invocation, invocation]);
  const revalidations = [[`/app/tenancies/${tenancyId}/inspections`], ["/home/inspections"]];
  expect(revalidate.mock.calls).toEqual([...revalidations, ...revalidations]);
});

it("rejects a changed workspace or operator before sharing the notice", async () => {
  getOrganization.mockResolvedValueOnce({ state: "active", active: { organizationId: tenancyId } });
  expect(await shareInspectionDepositNotice(noticeForm())).toMatchObject({ status: "error", message: expect.stringContaining("workspace changed") });
  expect(getUser).not.toHaveBeenCalled();
  getUser.mockResolvedValueOnce({ data: { user: { id: documentId } }, error: null });
  expect(await shareInspectionDepositNotice(noticeForm())).toMatchObject({ status: "error", message: expect.stringContaining("original operator") });
  expect(rpc).not.toHaveBeenCalled();
  expect(revalidate).not.toHaveBeenCalled();
});

it.each([
  { code: "42501", message: "DEPOSIT_NOTICE_RECIPIENT_UNAVAILABLE" },
  { code: "P0002", message: "DEPOSIT_NOTICE_ENTRY_UNAVAILABLE" },
  { code: "22023", message: "DEPOSIT_NOTICE_INPUT_INVALID" },
  { code: "23505", message: "DEPOSIT_NOTICE_ALREADY_SHARED" },
])("returns the existing business refusal for $message", async (error) => {
  rpc.mockResolvedValueOnce({ data: null, error });
  expect(await shareInspectionDepositNotice(noticeForm())).toMatchObject({ status: "error", message:
    error.code === "23505" ? expect.stringContaining("already been shared") : expect.any(String) });
  expect(rpc).toHaveBeenCalledOnce();
  expect(revalidate).not.toHaveBeenCalled();
});

it("leaves unknown responses uncertain and never revalidates without a recognized notice receipt", async () => {
  getUser.mockResolvedValueOnce({ data: { user: null }, error: { name: "AuthRetryableFetchError" } });
  expect(await shareInspectionDepositNotice(noticeForm())).toEqual({ status: "uncertain" });
  expect(rpc).not.toHaveBeenCalled();

  rpc.mockRejectedValueOnce(new TypeError("Disconnected"))
    .mockResolvedValueOnce({ data: "not-a-notice-id", error: null })
    .mockResolvedValueOnce({ data: { noticeId }, error: null })
    .mockResolvedValueOnce({ data: null, error: { code: "PGRST000" } });
  for (let i = 0; i < 4; i++) {
    expect(await shareInspectionDepositNotice(noticeForm())).toEqual({ status: "uncertain" });
  }
  expect(revalidate).not.toHaveBeenCalled();
});
