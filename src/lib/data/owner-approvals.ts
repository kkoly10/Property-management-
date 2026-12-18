import "server-only";

import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import type { DataMode } from "@/lib/data/maintenance";
import { queueRecordId } from "@/lib/data/queue-cursor";

export type OwnerApprovalItem = {
  approvalRequestId: string;
  ownerEntityId: string;
  ownerName: string;
  propertyName: string;
  unitCode: string | null;
  workOrderId: string;
  workOrderReference: string;
  workOrderStatus: string;
  scope: string;
  approvalType: string;
  amountMinor: number | null;
  currencyCode: string | null;
  evidenceCount: number;
  status: string;
  reason: string | null;
  requestedAt: string;
  decidedAt: string | null;
  version: number;
  /** The property's IANA zone, so request and decision times read in local time. */
  propertyTimeZone?: string;
};

export type OperatorOwnerApprovalItem = OwnerApprovalItem & { approvalRound?: number; latestRound?: number };

/** "checking": the current version is still being scanned. "unavailable": rejected, withdrawn or replaced. */
export type OwnerApprovalEvidenceAvailability = "available" | "checking" | "unavailable";

export type OwnerApprovalEvidenceFile = {
  documentId: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
  availability: OwnerApprovalEvidenceAvailability;
  /** "resident": a photo the resident sent with the request; it carries no title. */
  source: "work_order" | "resident";
};

const previewEvidence: OwnerApprovalEvidenceFile[] = [
  {
    documentId: "d3000000-0000-4000-8000-000000000001", title: "Furnace igniter before repair", mimeType: "image/jpeg",
    sizeBytes: 1_843_200, uploadedAt: "2026-07-23T16:05:00Z", availability: "available", source: "work_order",
  },
  {
    documentId: "d3000000-0000-4000-8000-000000000002", title: "Contractor estimate", mimeType: "application/pdf",
    sizeBytes: 248_000, uploadedAt: "2026-07-23T16:20:00Z", availability: "checking", source: "work_order",
  },
];

const evidenceAvailability = new Set<string>(["available", "checking", "unavailable"]);

function normalizeEvidence(data: unknown): OwnerApprovalEvidenceFile[] {
  const source = (data as Record<string, unknown> | null)?.evidence;
  if (!Array.isArray(source)) return [];
  return source.flatMap((raw) => {
    const file = raw as Record<string, unknown>;
    const documentId = queueRecordId(file.documentId);
    if (!documentId) return [];
    const sizeBytes = Number(file.sizeBytes);
    return [{
      documentId,
      title: String(file.title ?? ""),
      mimeType: String(file.mimeType ?? ""),
      sizeBytes: Number.isFinite(sizeBytes) && sizeBytes >= 0 ? sizeBytes : 0,
      uploadedAt: String(file.uploadedAt ?? ""),
      availability: evidenceAvailability.has(String(file.availability))
        ? file.availability as OwnerApprovalEvidenceAvailability : "unavailable",
      source: file.source === "resident" ? "resident" : "work_order",
    }];
  });
}

const previewApproval: OwnerApprovalItem = {
  approvalRequestId: "d0000000-0000-4000-8000-000000000001",
  ownerEntityId: "d1000000-0000-4000-8000-000000000001",
  ownerName: "Maple Court Holdings",
  propertyName: "Maple Court",
  unitCode: "101",
  workOrderId: "d2000000-0000-4000-8000-000000000001",
  workOrderReference: "WO-8A53D10B7E4C",
  workOrderStatus: "awaiting_approval",
  scope: "Diagnose and repair the furnace.",
  approvalType: "work_order_estimate",
  amountMinor: 150000,
  currencyCode: "USD",
  evidenceCount: 2,
  status: "pending",
  reason: null,
  requestedAt: "2026-07-23T16:30:00Z",
  decidedAt: null,
  version: 1,
};

const previewOperatorApproval = { ...previewApproval, approvalRound: 1, latestRound: 1 };

function roundNumber(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function normalizeItems(data: unknown): OperatorOwnerApprovalItem[] {
  const source = (data as Record<string, unknown> | null)?.items;
  if (!Array.isArray(source)) return [];
  return source.map((raw) => {
    const item = raw as Record<string, unknown>;
    const approvalRound = roundNumber(item.approvalRound);
    const latestRound = roundNumber(item.latestRound);
    return {
      approvalRequestId: String(item.approvalRequestId),
      ownerEntityId: String(item.ownerEntityId),
      ownerName: String(item.ownerName),
      propertyName: String(item.propertyName),
      unitCode: item.unitCode ? String(item.unitCode) : null,
      workOrderId: String(item.workOrderId),
      workOrderReference: String(item.workOrderReference),
      workOrderStatus: String(item.workOrderStatus),
      scope: String(item.scope),
      approvalType: String(item.approvalType),
      amountMinor: item.amountMinor !== null && item.amountMinor !== undefined ? Number(item.amountMinor) : null,
      currencyCode: item.currencyCode ? String(item.currencyCode) : null,
      evidenceCount: Number(item.evidenceCount),
      status: String(item.status),
      reason: item.reason ? String(item.reason) : null,
      requestedAt: String(item.requestedAt),
      decidedAt: item.decidedAt ? String(item.decidedAt) : null,
      version: Number(item.version),
      ...(typeof item.propertyTimeZone === "string" && item.propertyTimeZone ? { propertyTimeZone: item.propertyTimeZone } : {}),
      ...(approvalRound && latestRound ? { approvalRound, latestRound } : {}),
    };
  });
}

type ApprovalPage<Item = OwnerApprovalItem> = { mode: DataMode; items: Item[]; nextId: string | null; requestId?: string };
type OwnerApprovalView = "pending" | "history";
type OwnerApprovalWorkspace = ApprovalPage & { summary: { pending: number; history: number }; invalidCursor?: boolean };
export type OperatorOwnerApprovalView = "open" | "history";
type OperatorApprovalWorkspace = ApprovalPage & { summary: { open: number; history: number }; invalidCursor?: boolean };
type OperatorApprovalDetail = { mode: DataMode; item?: OperatorOwnerApprovalItem; maintenanceRequestId?: string | null; requestId?: string };
export type OperatorWorkOrderApprovals = ApprovalPage<OperatorOwnerApprovalItem> & {
  latestReview?: { round: number; pending: number; approved: number; rejected: number; canceled: number; expired: number };
};
const emptyPage = { items: [], nextId: null };

export async function getOwnerApprovalWorkspace(
  view: OwnerApprovalView = "pending", afterId: string | null = null, limit = 25,
): Promise<OwnerApprovalWorkspace> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", items: view === "pending" && !afterId ? [previewApproval] : [], nextId: null,
    summary: { pending: 1, history: 0 },
  };
  const unavailable = () => ({ mode: "error" as const, ...emptyPage, summary: { pending: 0, history: 0 }, requestId: crypto.randomUUID() });
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_owner_approval_page", {
      p_view: view, p_after_id: afterId, p_limit: limit,
    });
    if (afterId && error?.code === "22023" && error.message === "INVALID_APPROVAL_CURSOR") {
      return { ...unavailable(), invalidCursor: true };
    }
    if (error || !data) throw error ?? new Error("Owner approvals are unavailable.");
    return {
      mode: "ready", items: normalizeItems(data), nextId: queueRecordId(data.nextId),
      summary: { pending: Number(data.summary.pending), history: Number(data.summary.history) },
    };
  } catch {
    return unavailable();
  }
}

export async function getOwnerApprovalDetail(approvalRequestId: string): Promise<{
  mode: DataMode; item?: OwnerApprovalItem; evidence?: OwnerApprovalEvidenceFile[]; actorId?: string | null; requestId?: string;
}> {
  if (!getPublicSupabaseConfig()) {
    const preview = previewApproval.approvalRequestId === approvalRequestId;
    return { mode: "setup", item: preview ? previewApproval : undefined, evidence: preview ? previewEvidence : [] };
  }
  if (!queueRecordId(approvalRequestId)) return { mode: "ready" };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_owner_approval_detail", { p_approval_id: approvalRequestId });
    if (error || !data) throw error ?? new Error("Owner approval is unavailable.");
    const item = normalizeItems(data)[0];
    // The same read authorizes the item and its evidence list, so an empty item always has no files.
    const evidence = item ? normalizeEvidence(data) : [];
    if (item?.status !== "pending") return { mode: "ready", item, evidence };

    const auth = await supabase.auth.getUser().catch(() => null);
    const actorId = auth && !auth.error ? auth.data.user?.id ?? null : null;
    return { mode: "ready", item, evidence, actorId };
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() };
  }
}

export async function getOperatorOwnerApprovalWorkspace(
  organizationId: string | null, workOrderId: string, afterId: string | null = null,
): Promise<OperatorWorkOrderApprovals> {
  if (!getPublicSupabaseConfig()) {
    if (workOrderId !== previewApproval.workOrderId) return { mode: "setup", ...emptyPage };
    return { mode: "setup", items: afterId ? [] : [previewOperatorApproval], nextId: null,
      latestReview: { round: 1, pending: 1, approved: 0, rejected: 0, canceled: 0, expired: 0 } };
  }
  if (!organizationId) return { mode: "error", ...emptyPage };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_work_order_approvals", {
      p_organization_id: organizationId, p_work_order_id: workOrderId, p_after_id: afterId, p_limit: 25,
    });
    if (error || !data) throw error ?? new Error("Work-order approvals are unavailable.");
    const review = data.latestReview;
    const round = roundNumber(review?.round);
    return {
      mode: "ready", items: normalizeItems(data), nextId: queueRecordId(data.nextId),
      latestReview: round ? { round, pending: Number(review.pending), approved: Number(review.approved),
        rejected: Number(review.rejected), canceled: Number(review.canceled), expired: Number(review.expired) } : undefined,
    };
  } catch {
    return { mode: "error", ...emptyPage, requestId: crypto.randomUUID() };
  }
}

export async function getOperatorOwnerApprovalPage(
  organizationId: string | null, view: OperatorOwnerApprovalView, afterId: string | null,
): Promise<OperatorApprovalWorkspace> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", items: view === "open" && !afterId ? [previewApproval] : [], nextId: null,
    summary: { open: 1, history: 0 },
  };
  const unavailable = () => ({ mode: "error" as const, ...emptyPage, summary: { open: 0, history: 0 }, requestId: crypto.randomUUID() });
  if (!organizationId) return unavailable();
  try {
    const { data, error } = await (await createClient()).rpc("get_operator_owner_approval_page", {
      p_organization_id: organizationId, p_view: view, p_after_id: afterId, p_limit: 25,
    });
    if (error?.message === "INVALID_APPROVAL_CURSOR") return { ...unavailable(), invalidCursor: true };
    if (error || !data?.summary) return unavailable();
    return {
      mode: "ready", items: normalizeItems(data), nextId: queueRecordId(data.nextId),
      summary: { open: Number(data.summary.open), history: Number(data.summary.history) },
    };
  } catch {
    return unavailable();
  }
}

export async function getOperatorOwnerApprovalDetail(
  organizationId: string | null, approvalRequestId: string,
): Promise<OperatorApprovalDetail> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", item: previewApproval.approvalRequestId === approvalRequestId ? previewOperatorApproval : undefined,
  };
  if (!organizationId || !queueRecordId(approvalRequestId)) return { mode: "ready" };
  try {
    const { data, error } = await (await createClient()).rpc("get_operator_owner_approval_detail", {
      p_organization_id: organizationId, p_approval_id: approvalRequestId,
    });
    if (error || !data) return { mode: "error", requestId: crypto.randomUUID() };
    const item = normalizeItems(data)[0];
    return item?.approvalRequestId === approvalRequestId.toLowerCase()
      ? { mode: "ready", item, maintenanceRequestId: queueRecordId(data.maintenanceRequestId) } : { mode: "ready" };
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() };
  }
}
