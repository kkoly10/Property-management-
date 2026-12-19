import "server-only";

import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { queueRecordId } from "@/lib/data/queue-cursor";
import { scheduledResidentVisitSchema, visitUpdateSchema, type ScheduledResidentVisit, type VisitUpdate } from "@/lib/operations/work-order-visits";
import { unassignedMaintenanceDispositionSchema } from "@/lib/validation/maintenance";
import { maintenanceAssigneesSchema, type MaintenanceAssignees } from "@/lib/validation/maintenance-assignment";

const maintenanceRequestPhotoSchema = z.object({
  documentId: z.uuid(),
  mimeType: z.string(),
  sizeBytes: z.coerce.number().int().nonnegative(),
  uploadedAt: z.string().nullable(),
  availability: z.enum(["available", "checking", "unavailable"]),
});
export type MaintenanceRequestPhoto = z.infer<typeof maintenanceRequestPhotoSchema>;

/** The resident's photos on a request, as staff may see them. Null when the list cannot be read. */
export async function getMaintenanceRequestPhotos(organizationId: string, requestId: string): Promise<MaintenanceRequestPhoto[] | null> {
  if (!getPublicSupabaseConfig() || !queueRecordId(requestId)) return null;
  const { data, error } = await (await createClient()).rpc("get_maintenance_request_photos", {
    p_organization_id: organizationId, p_request_id: requestId,
  });
  const parsed = z.array(maintenanceRequestPhotoSchema).safeParse(data);
  return error || !parsed.success ? null : parsed.data;
}

/** Who may take this request, for the reassignment control. Null when the list cannot be read. */
export async function getMaintenanceAssignees(organizationId: string, requestId: string): Promise<MaintenanceAssignees | null> {
  if (!getPublicSupabaseConfig() || !queueRecordId(requestId)) return null;
  const { data, error } = await (await createClient()).rpc("list_maintenance_assignees", {
    p_organization_id: organizationId, p_maintenance_request_id: requestId,
  });
  const parsed = maintenanceAssigneesSchema.safeParse(data);
  return error || !parsed.success ? null : parsed.data;
}

export async function getUnassignedMaintenanceDisposition(organizationId: string, requestId: string) {
  const { data, error } = await (await createClient()).rpc("get_unassigned_maintenance_disposition", {
    p_organization_id: organizationId, p_request_id: requestId,
  });
  const disposition = unassignedMaintenanceDispositionSchema.safeParse(data);
  return error || !disposition.success ? null : disposition.data;
}

export type DataMode = "setup" | "ready" | "error";
export type MaintenanceTenancy = { tenancyId: string; organizationId: string; propertyName: string; unitCode: string };
export type ResidentMaintenanceItem = {
  maintenanceRequestId: string; publicReference: string; propertyName: string; unitCode: string; category: string;
  propertyTimeZone?: string;
  title: string; description: string; priorityRequested: string | null; residentVisibleStatus: string;
  accessPermission: string | null; preferredTimes: Array<{ start: string; end: string }>; createdAt: string;
  closedAt: string | null; evidenceCount: number;
};
export type OperatorWorkOrder = {
  workOrderId: string; publicReference: string; status: string; scope: string;
  vendorId: string | null; vendorName: string | null;
  scheduledStart: string | null; scheduledEnd: string | null; startedAt: string | null;
  completedAt: string | null; completionSummary: string | null;
  /** Written for the resident; shown to them once the work is completed. */
  residentNote: string | null;
  estimatedCostMinor: number | null; actualCostMinor: number | null; currencyCode: string | null;
  ownerApprovalRequired: boolean; ownerApprovalStatus: string | null;
  canceledReason: string | null; version: number; evidenceCount: number;
  cost: { journalTransactionId: string; amountMinor: number; currencyCode: string } | null;
};

/** Who on the team owns the request — distinct from who does the work (see workOrderAssignee). */
export function responsibleLabel(item: Pick<OperatorMaintenanceItem, "assignee">) {
  if (item.assignee === undefined) return null;
  if (!item.assignee || !item.assignee.active) return "No one responsible yet";
  return item.assignee.isMe ? "Responsible: you" : `Responsible: ${item.assignee.displayName}`;
}

export function workOrderAssignee(workOrder: OperatorWorkOrder | null) {
  if (workOrder?.vendorName) return workOrder.vendorName;
  const activeInHouse = workOrder && !workOrder.vendorId
    && ["accepted", "scheduled", "in_progress", "awaiting_approval", "completed", "closed"].includes(workOrder.status);
  return activeInHouse ? "In-house team" : "Assignment pending";
}

export type OperatorMaintenanceItem = {
  maintenanceRequestId: string; organizationId: string; publicReference: string; propertyName: string; unitCode: string; category: string;
  propertyTimeZone?: string;
  title: string; description: string; priorityRequested: string | null; officialPriority: string; status: string;
  accessPermission: string | null; preferredTimes: Array<{ start: string; end: string }>; createdAt: string;
  targetAt: string | null; evidenceCount: number; workOrder: OperatorWorkOrder | null;
  canAssignWorkOrder?: boolean;
  /** May dispatch: choose a vendor, set costs, cancel, close, reassign. Absent on an older read. */
  canManage?: boolean;
  /** The request is assigned to the signed-in technician, who may work it in-house. */
  canWork?: boolean;
  /** The staff member responsible for the request. Null when nobody at the property can manage maintenance. */
  assignee?: MaintenanceAssignee | null;
  version?: number;
};
export type MaintenanceAssignee = { membershipId: string; displayName: string; roleCode: string; isMe: boolean; active: boolean };

function normalizeAssignee(value: unknown): MaintenanceAssignee | null {
  if (!value || typeof value !== "object") return null;
  const a = value as Record<string, unknown>;
  if (!z.uuid().safeParse(a.membershipId).success) return null;
  return { membershipId: String(a.membershipId), displayName: String(a.displayName ?? "Team member"), roleCode: String(a.roleCode ?? ""),
    isMe: a.isMe === true, active: a.active !== false };
}
export type Vendor = { vendorId: string; displayName: string; email: string | null; phoneE164: string | null; status: string };
/**
 * The management view of a vendor. It differs from `Vendor` in two ways that matter: it exists for
 * every status rather than only the assignable ones, and it carries the usage context an operator
 * needs before archiving someone — plus `canManage`, so a read-only role is told it cannot write
 * instead of finding out from a rejected request.
 */
export type ManagedVendor = Vendor & {
  createdAt: string;
  workOrderCount: number;
  openWorkOrderCount: number;
  lastAssignedAt: string | null;
  canManage: boolean;
};

const previewTenancy: MaintenanceTenancy = { tenancyId: "20000000-0000-4000-8000-000000000002", organizationId: "10000000-0000-4000-8000-000000000001", propertyName: "Maple Court", unitCode: "101" };
const previewResidentItem: ResidentMaintenanceItem = {
  maintenanceRequestId: "a0000000-0000-4000-8000-000000000001", publicReference: "MR-6C29A4F817D2", propertyName: "Maple Court", unitCode: "101",
  propertyTimeZone: "America/New_York",
  category: "plumbing", title: "Kitchen sink is leaking", description: "Water is dripping beneath the kitchen sink.", priorityRequested: "medium",
  residentVisibleStatus: "submitted", accessPermission: "Call before entering.", preferredTimes: [], createdAt: "2026-07-22T14:30:00Z", closedAt: null, evidenceCount: 2,
};
const objects = (value: unknown, key: string) => Array.isArray((value as Record<string, unknown> | null)?.[key]) ? (value as Record<string, unknown[]>)[key] : [];
const windows = (value: unknown) => Array.isArray(value) ? value.flatMap((raw) => {
  const item = raw as Record<string, unknown>;
  return item.start && item.end ? [{ start: String(item.start), end: String(item.end) }] : [];
}) : [];

function normalizeTenancies(data: unknown): MaintenanceTenancy[] {
  return objects(data, "tenancies").map((raw) => { const item = raw as Record<string, unknown>; return {
    tenancyId: String(item.tenancyId), organizationId: String(item.organizationId), propertyName: String(item.propertyName), unitCode: String(item.unitCode),
  }; });
}
function normalizeResidentItems(data: unknown): ResidentMaintenanceItem[] {
  return objects(data, "items").map((raw) => { const item = raw as Record<string, unknown>; return {
    maintenanceRequestId: String(item.maintenanceRequestId), publicReference: String(item.publicReference), propertyName: String(item.propertyName), unitCode: String(item.unitCode),
    propertyTimeZone: typeof item.propertyTimeZone === "string" ? item.propertyTimeZone : undefined,
    category: String(item.category), title: String(item.title), description: String(item.description), priorityRequested: item.priorityRequested ? String(item.priorityRequested) : null,
    residentVisibleStatus: String(item.residentVisibleStatus), accessPermission: item.accessPermission ? String(item.accessPermission) : null,
    preferredTimes: windows(item.preferredTimes), createdAt: String(item.createdAt), closedAt: item.closedAt ? String(item.closedAt) : null, evidenceCount: Number(item.evidenceCount),
  }; });
}
function normalizeWorkOrder(value: unknown): OperatorWorkOrder | null {
  if (!value || typeof value !== "object") return null;
  const w = value as Record<string, unknown>;
  if (!w.workOrderId) return null;
  return {
    workOrderId: String(w.workOrderId), publicReference: String(w.publicReference), status: String(w.status), scope: String(w.scope),
    vendorId: w.vendorId ? String(w.vendorId) : null, vendorName: w.vendorName ? String(w.vendorName) : null,
    scheduledStart: w.scheduledStart ? String(w.scheduledStart) : null, scheduledEnd: w.scheduledEnd ? String(w.scheduledEnd) : null,
    startedAt: w.startedAt ? String(w.startedAt) : null, completedAt: w.completedAt ? String(w.completedAt) : null,
    completionSummary: w.completionSummary ? String(w.completionSummary) : null,
    residentNote: typeof w.residentNote === "string" && w.residentNote ? w.residentNote : null,
    estimatedCostMinor: w.estimatedCostMinor !== null && w.estimatedCostMinor !== undefined ? Number(w.estimatedCostMinor) : null,
    actualCostMinor: w.actualCostMinor !== null && w.actualCostMinor !== undefined ? Number(w.actualCostMinor) : null,
    currencyCode: w.currencyCode ? String(w.currencyCode) : null,
    ownerApprovalRequired: Boolean(w.ownerApprovalRequired), ownerApprovalStatus: w.ownerApprovalStatus ? String(w.ownerApprovalStatus) : null,
    canceledReason: w.canceledReason ? String(w.canceledReason) : null, version: Number(w.version), evidenceCount: Number(w.evidenceCount),
    cost: normalizeWorkOrderCost(w.cost),
  };
}
function normalizeWorkOrderCost(value: unknown): OperatorWorkOrder["cost"] {
  if (!value || typeof value !== "object") return null;
  const c = value as Record<string, unknown>;
  if (!c.journalTransactionId) return null;
  return { journalTransactionId: String(c.journalTransactionId), amountMinor: Number(c.amountMinor), currencyCode: String(c.currencyCode) };
}
function normalizeOperatorItems(data: unknown): OperatorMaintenanceItem[] {
  return objects(data, "items").map((raw) => { const item = raw as Record<string, unknown>; return {
    maintenanceRequestId: String(item.maintenanceRequestId), organizationId: String(item.organizationId), publicReference: String(item.publicReference), propertyName: String(item.propertyName), unitCode: String(item.unitCode),
    propertyTimeZone: typeof item.propertyTimeZone === "string" ? item.propertyTimeZone : undefined,
    category: String(item.category), title: String(item.title), description: String(item.description), priorityRequested: item.priorityRequested ? String(item.priorityRequested) : null,
    officialPriority: String(item.officialPriority), status: String(item.status), accessPermission: item.accessPermission ? String(item.accessPermission) : null,
    preferredTimes: windows(item.preferredTimes), createdAt: String(item.createdAt), targetAt: item.targetAt ? String(item.targetAt) : null, evidenceCount: Number(item.evidenceCount),
    workOrder: normalizeWorkOrder(item.workOrder),
    ...(typeof item.canAssignWorkOrder === "boolean" ? { canAssignWorkOrder: item.canAssignWorkOrder } : {}),
    ...(typeof item.canManage === "boolean" ? { canManage: item.canManage } : {}),
    ...(typeof item.canWork === "boolean" ? { canWork: item.canWork } : {}),
    ...(Object.hasOwn(item, "assignee") ? { assignee: normalizeAssignee(item.assignee) } : {}),
    ...(Number.isSafeInteger(item.version) ? { version: Number(item.version) } : {}),
  }; });
}
function normalizeVendors(data: unknown): Vendor[] {
  return Array.isArray(data) ? data.map((raw) => { const item = raw as Record<string, unknown>; return {
    vendorId: String(item.vendorId), displayName: String(item.displayName), email: item.email ? String(item.email) : null,
    phoneE164: item.phoneE164 ? String(item.phoneE164) : null, status: String(item.status),
  }; }) : [];
}

type ResidentMaintenanceView = "open" | "history";
export type OperatorMaintenanceView = ResidentMaintenanceView | "untriaged" | "assigned" | "overdue" | "mine";
type ResidentMaintenanceWorkspace = {
  mode: DataMode;
  tenancies: MaintenanceTenancy[];
  items: ResidentMaintenanceItem[];
  summary: { open: number; history: number };
  nextId: string | null;
  requestId?: string;
};
type OperatorMaintenanceWorkspace = {
  mode: DataMode;
  items: OperatorMaintenanceItem[];
  summary: ResidentMaintenanceWorkspace["summary"] & { overdue: number; untriaged: number; assigned: number; mine: number };
  nextId: string | null;
  requestId?: string;
};
const residentSummary = { open: 0, history: 0 };
const operatorSummary = { ...residentSummary, overdue: 0, untriaged: 0, assigned: 0, mine: 0 };
const previewOperatorItem: OperatorMaintenanceItem = {
  ...previewResidentItem, organizationId: previewTenancy.organizationId, officialPriority: "medium", status: "new",
  targetAt: null, workOrder: null,
};

export async function getResidentMaintenanceWorkspace(
  view: ResidentMaintenanceView = "open", afterId: string | null = null,
): Promise<ResidentMaintenanceWorkspace> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", tenancies: [previewTenancy], items: view === "open" && !afterId ? [previewResidentItem] : [],
    summary: { ...residentSummary, open: 1 }, nextId: null,
  };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_resident_maintenance_page", {
      p_view: view, p_after_id: afterId, p_limit: 25,
    });
    if (error || !data) throw error ?? new Error("Maintenance is unavailable.");
    return {
      mode: "ready", tenancies: normalizeTenancies(data), items: normalizeResidentItems(data),
      summary: { open: Number(data.summary.open), history: Number(data.summary.history) },
      nextId: queueRecordId(data.nextId),
    };
  } catch {
    return { mode: "error", tenancies: [], items: [], summary: residentSummary, nextId: null, requestId: crypto.randomUUID() };
  }
}

type MaintenanceDetail<Item> = { mode: DataMode; item?: Item; requestId?: string };
/** What staff wrote for the resident about finished work. Present only once the work is completed. */
const completionNoteSchema = z.object({ note: z.string().min(1).max(1000), updatedAt: z.string() });
export type ResidentCompletionNote = z.infer<typeof completionNoteSchema>;
/** The staff member assigned to the request: a first name and initial, and whether a scan-clean photo exists. */
const assignedStaffSchema = z.object({
  membershipId: z.uuid(), name: z.string().min(1).max(60).nullable(), hasPhoto: z.boolean(), role: z.enum(["technician", "coordinator"]),
});
export type ResidentAssignedStaff = z.infer<typeof assignedStaffSchema>;
type ResidentMaintenanceDetail = MaintenanceDetail<ResidentMaintenanceItem> & {
  scheduledVisit?: ScheduledResidentVisit;
  latestVisitUpdate?: VisitUpdate;
  completionNote?: ResidentCompletionNote;
  assignedStaff?: ResidentAssignedStaff;
};

export async function getResidentMaintenanceDetail(requestId: string): Promise<ResidentMaintenanceDetail> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", item: requestId === previewResidentItem.maintenanceRequestId ? previewResidentItem : undefined,
  };
  if (!queueRecordId(requestId)) return { mode: "ready" };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_resident_maintenance_detail", { p_request_id: requestId });
    if (error || !data) throw error ?? new Error("Maintenance is unavailable.");
    const item = normalizeResidentItems(data)[0];
    if (!item) return { mode: "ready" };
    // Retain the recorded update if the app is still paired with the earlier detail projection.
    const latest = Object.hasOwn(data, "latestVisitUpdate") ? data.latestVisitUpdate
      : (await supabase.rpc("get_resident_work_order_visit_update", { p_request_id: requestId })).data;
    return {
      mode: "ready", item,
      scheduledVisit: scheduledResidentVisitSchema.safeParse(data.scheduledVisit).data,
      latestVisitUpdate: visitUpdateSchema.safeParse(latest).data,
      completionNote: completionNoteSchema.safeParse(data.completionNote).data,
      assignedStaff: assignedStaffSchema.safeParse(data.assignedStaff).data,
    };
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() };
  }
}

export async function getOperatorMaintenanceWorkspace(
  organizationId: string | null, view: OperatorMaintenanceView = "open", afterId: string | null = null,
): Promise<OperatorMaintenanceWorkspace> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", summary: { ...operatorSummary, open: 1, untriaged: 1 },
    items: (view === "open" || view === "untriaged") && !afterId ? [previewOperatorItem] : [], nextId: null,
  };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_maintenance_page", {
      p_organization_id: organizationId, p_view: view, p_after_id: afterId, p_limit: 25,
    });
    if (error || !data) throw error ?? new Error("Maintenance is unavailable.");
    const summary = data.summary;
    return {
      mode: "ready",
      summary: {
        open: Number(summary.open), overdue: Number(summary.overdue), untriaged: Number(summary.untriaged),
        assigned: Number(summary.assigned), history: Number(summary.history),
        // Absent until the database has the "mine" queue; an older read reports none.
        mine: Number(summary.mine ?? 0),
      },
      items: normalizeOperatorItems(data),
      nextId: queueRecordId(data.nextId),
    };
  } catch {
    return { mode: "error", summary: operatorSummary, items: [], nextId: null, requestId: crypto.randomUUID() };
  }
}

export async function getOperatorWorkOrderDetail(
  organizationId: string | null, requestId: string,
): Promise<MaintenanceDetail<OperatorMaintenanceItem>> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", item: requestId === previewOperatorItem.maintenanceRequestId ? previewOperatorItem : undefined,
  };
  if (!queueRecordId(requestId)) return { mode: "ready" };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_maintenance_detail", {
      p_organization_id: organizationId, p_request_id: requestId,
    });
    if (error || !data) throw error ?? new Error("Maintenance is unavailable.");
    return { mode: "ready", item: normalizeOperatorItems(data)[0] };
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() };
  }
}

function normalizeManagedVendors(data: unknown): ManagedVendor[] {
  return Array.isArray(data) ? data.map((raw) => { const item = raw as Record<string, unknown>; return {
    vendorId: String(item.vendorId), displayName: String(item.displayName), email: item.email ? String(item.email) : null,
    phoneE164: item.phoneE164 ? String(item.phoneE164) : null, status: String(item.status), createdAt: String(item.createdAt),
    workOrderCount: Number(item.workOrderCount ?? 0), openWorkOrderCount: Number(item.openWorkOrderCount ?? 0),
    lastAssignedAt: item.lastAssignedAt ? String(item.lastAssignedAt) : null, canManage: Boolean(item.canManage),
  }; }) : [];
}

const previewManagedVendor: ManagedVendor & { status: "active" } = {
  vendorId: "b0000000-0000-4000-8000-000000000001", displayName: "Ready Fix Plumbing", email: "dispatch@readyfix.example",
  phoneE164: "+14045551234", status: "active", createdAt: "2026-07-22T14:30:00Z",
  workOrderCount: 1, openWorkOrderCount: 0, lastAssignedAt: "2026-07-23T09:00:00Z", canManage: true,
};

export async function getOperatorVendorDirectory(organizationId: string | null): Promise<{ mode: DataMode; vendors: Vendor[]; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", vendors: [{ vendorId: "b0000000-0000-4000-8000-000000000001", displayName: "Ready Fix Plumbing", email: "dispatch@readyfix.example", phoneE164: "+14045551234", status: "active" }] };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_vendor_directory", { p_organization_id: organizationId });
    if (error || !data) throw error ?? new Error("Vendors are unavailable.");
    return { mode: "ready", vendors: normalizeVendors(data) };
  } catch { return { mode: "error", vendors: [], requestId: crypto.randomUUID() }; }
}

/**
 * Every vendor the caller may see, in every status.
 *
 * Deliberately a different function from `getOperatorVendorDirectory`, which filters to `active` and
 * is what the work-order assignment screen reads. Keeping them apart is what lets a vendor disappear
 * from new work orders the moment they go inactive while staying visible to the people who have to
 * manage them.
 */
export async function getOperatorVendorManagement(organizationId: string | null): Promise<{ mode: DataMode; vendors: ManagedVendor[]; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", vendors: [previewManagedVendor] };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_vendor_management_workspace", { p_organization_id: organizationId });
    if (error || !data) throw error ?? new Error("Vendors are unavailable.");
    return { mode: "ready", vendors: normalizeManagedVendors(data) };
  } catch { return { mode: "error", vendors: [], requestId: crypto.randomUUID() }; }
}

export const vendorDirectoryViews = ["all", "active", "inactive", "archived"] as const;
type VendorDirectoryView = (typeof vendorDirectoryViews)[number];
const vendorDirectoryPageSize = 25;
const managedVendorSchema = z.object({
  vendorId: z.uuid(), displayName: z.string(), email: z.string().nullable(), phoneE164: z.string().nullable(),
  status: z.enum(["active", "inactive", "archived"]), createdAt: z.string(), workOrderCount: z.int().nonnegative(),
  openWorkOrderCount: z.int().nonnegative(), lastAssignedAt: z.string().nullable(), canManage: z.boolean(),
});
const vendorManagementPageSchema = z.object({
  summary: z.object({ all: z.int().nonnegative(), active: z.int().nonnegative(), inactive: z.int().nonnegative(), archived: z.int().nonnegative() }),
  items: z.array(managedVendorSchema).max(vendorDirectoryPageSize), nextId: z.uuid().nullable(), invalidCursor: z.boolean(),
  // Absent before 20261219030000; read as "may manage" so an older database keeps today's page.
  canManage: z.boolean().optional(),
});
type VendorManagementPage = z.infer<typeof vendorManagementPageSchema>;
const emptyVendorManagementPage: VendorManagementPage = {
  summary: { all: 0, active: 0, inactive: 0, archived: 0 }, items: [], nextId: null, invalidCursor: false,
};

export async function getOperatorVendorManagementPage(
  organizationId: string | null, view: VendorDirectoryView, afterId: string | null,
): Promise<VendorManagementPage & { mode: DataMode; requestId?: string }> {
  if (!getPublicSupabaseConfig()) {
    return { mode: "setup", ...emptyVendorManagementPage, summary: { all: 1, active: 1, inactive: 0, archived: 0 },
      items: !afterId && (view === "all" || view === "active") ? [previewManagedVendor] : [], invalidCursor: Boolean(afterId) };
  }
  if (!organizationId) return { mode: "error", ...emptyVendorManagementPage };
  try {
    const { data, error } = await (await createClient()).rpc("get_operator_vendor_management_page", {
      p_organization_id: organizationId, p_view: view, p_after_id: afterId, p_limit: vendorDirectoryPageSize,
    });
    if (error) throw error;
    const page = vendorManagementPageSchema.parse(data);
    if (page.nextId && (page.items.length !== vendorDirectoryPageSize || page.nextId !== page.items.at(-1)?.vendorId)) {
      throw new Error("Invalid vendor page continuation.");
    }
    return { mode: "ready", ...page };
  } catch {
    return { mode: "error", ...emptyVendorManagementPage, requestId: crypto.randomUUID() };
  }
}

/**
 * Whether the caller may add or change vendors, which takes workspace-wide maintenance.manage. A
 * coordinator limited to some properties may assign any active vendor but not add one. When the
 * answer is unknown (preview, an error) the add control stays and the API answers for itself.
 */
export async function getVendorDirectoryAccess(organizationId: string | null): Promise<{ canManage: boolean }> {
  if (!getPublicSupabaseConfig() || !organizationId) return { canManage: true };
  try {
    const { data, error } = await (await createClient()).rpc("get_operator_vendor_management_page", {
      p_organization_id: organizationId, p_view: "active", p_after_id: null, p_limit: 1,
    });
    if (error) throw error;
    return { canManage: vendorManagementPageSchema.parse(data).canManage !== false };
  } catch {
    return { canManage: true };
  }
}

export async function getOperatorVendorDetail(
  organizationId: string | null, vendorId: string,
): Promise<{ mode: DataMode; vendor?: ManagedVendor; requestId?: string }> {
  if (!getPublicSupabaseConfig()) {
    return { mode: "setup", vendor: vendorId === previewManagedVendor.vendorId ? previewManagedVendor : undefined };
  }
  if (!organizationId) return { mode: "error", requestId: crypto.randomUUID() };
  if (!queueRecordId(vendorId)) return { mode: "ready" };
  try {
    const { data, error } = await (await createClient()).rpc("get_operator_vendor_management_detail", {
      p_organization_id: organizationId, p_vendor_id: vendorId,
    });
    if (error) throw error;
    if (!data) return { mode: "ready" };
    const vendor = managedVendorSchema.parse(data);
    if (vendor.vendorId !== vendorId.toLowerCase()) throw new Error("Invalid vendor detail.");
    return { mode: "ready", vendor };
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() };
  }
}
