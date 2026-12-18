import "server-only";

import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { getRelationshipInvitationDelivery, INVITATION_DELIVERY_STATES, type InvitationDeliveryState } from "@/lib/data/invitation-delivery";
import { createClient } from "@/lib/supabase/server";
import type { DataMode } from "@/lib/data/maintenance";

export type OwnerStatementSummary = {
  statementSnapshotId: string;
  statementSeriesId: string;
  versionNumber: number;
  ownerEntityId: string;
  ownerName: string;
  propertyId: string;
  propertyName: string;
  periodStart: string;
  periodEnd: string;
  currencyCode: string;
  incomeMinor: number;
  expenseMinor: number;
  managementFeeMinor: number;
  netOwnerPositionMinor: number;
  remittedMinor: number;
  ownerPayableMinor: number;
  finalizedAt: string;
  sha256Hex: string;
};

export type OwnerRemittance = {
  remittanceId: string;
  publicReference: string;
  statementSnapshotId: string | null;
  ownerEntityId?: string;
  propertyId?: string;
  propertyName?: string;
  amountMinor: number;
  currencyCode: string;
  paidOn: string;
  externalReference: string | null;
  recordedAt: string;
  evidenceDocumentId: string;
};

export type OwnerRemittanceEvidence = {
  documentId: string;
  title: string;
  originalFilename: string;
};

export type OperatorOwnerStatementContext = {
  organizationId: string;
  settlementOnly: boolean;
  settlementVerificationRequired: boolean;
  ownerEntityId: string;
  ownerName: string;
  email: string | null;
  invitationState: "active" | "invited" | "not_invited";
  /** Whether the invitation email left. Null unless this owner has a pending invitation. */
  invitationDelivery: InvitationDeliveryState | null;
  propertyId: string;
  propertyName: string;
  accountingBookId: string;
  currencyCode: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  ownerPayableMinor: number;
  evidenceDocuments: OwnerRemittanceEvidence[];
  remittances: OwnerRemittance[];
  latestStatement: {
    statementSnapshotId: string;
    statementSeriesId: string;
    periodStart: string;
    periodEnd: string;
    versionNumber: number;
    netOwnerPositionMinor: number;
    remittedMinor: number;
    availableToRemitMinor: number;
    finalizedAt: string;
  } | null;
};

export type OwnerRemittanceStatement = NonNullable<OperatorOwnerStatementContext["latestStatement"]>;

const remittanceStatementSchema = z.object({
  statementSnapshotId: z.uuid(),
  statementSeriesId: z.uuid(),
  periodStart: z.iso.date(),
  periodEnd: z.iso.date(),
  versionNumber: z.int().positive(),
  netOwnerPositionMinor: z.int(),
  remittedMinor: z.int().nonnegative(),
  availableToRemitMinor: z.int().nonnegative(),
  finalizedAt: z.string(),
});

const preparationPageSize = 25;
const preparationCursorSchema = z.object({ propertyId: z.uuid(), ownerEntityId: z.uuid() });
type PreparationCursor = z.infer<typeof preparationCursorSchema>;
const preparationRowSchema = z.object({
  ...preparationCursorSchema.shape,
  organizationId: z.uuid(), accountingBookId: z.uuid(), ownerName: z.string(), propertyName: z.string(),
  currencyCode: z.string(), effectiveFrom: z.iso.date(), effectiveTo: z.iso.date().nullable(),
  ownerPayableMinor: z.int(), settlementOnly: z.boolean(), inviteHere: z.boolean(), email: z.string().nullable(),
  invitationState: z.enum(["active", "invited", "not_invited"]), invitationDelivery: z.enum(INVITATION_DELIVERY_STATES).nullable(),
  latestStatement: remittanceStatementSchema.nullable(),
});
const preparationPageSchema = z.object({
  items: z.array(preparationRowSchema).max(preparationPageSize), total: z.int().nonnegative(),
  next: preparationCursorSchema.nullable(), invalidCursor: z.boolean(),
});
type PreparationPage = z.infer<typeof preparationPageSchema>;
const emptyPreparation: PreparationPage = { items: [], total: 0, next: null, invalidCursor: false };

export function ownerStatementPreparationCursor(value: unknown) {
  if (typeof value !== "string") return null;
  const [view, propertyId, ownerEntityId, extra] = value.split(".", 4);
  if (view !== "all" || extra !== undefined) return null;
  const parsed = preparationCursorSchema.safeParse({ propertyId, ownerEntityId });
  return parsed.success ? parsed.data : null;
}

export function ownerStatementPreparationAnchor({ propertyId, ownerEntityId }: PreparationCursor) {
  return `${propertyId}.${ownerEntityId}`;
}

const remittanceSeriesSchema = z.object({
  items: z.array(remittanceStatementSchema),
  selected: remittanceStatementSchema.nullable(),
  nextId: z.uuid().nullable(),
});

export type OwnerRemittanceStatementSeries =
  | ({ mode: "ready" } & z.infer<typeof remittanceSeriesSchema>)
  | { mode: "unavailable" | "cursorUnavailable" };

export type OwnerStatementLine = {
  accountCode: string;
  accountName: string;
  category: "income" | "expense" | "management_fee";
  amountMinor: number;
  transactionCount: number;
};

const ownerStatementVersionLink = z.object({ statementSnapshotId: z.uuid(), versionNumber: z.int().positive() });
const ownerStatementVersionHistory = z.object({
  previous: ownerStatementVersionLink.nullable(),
  latest: ownerStatementVersionLink.nullable(),
});

export type OwnerStatementDetail = {
  statementSnapshotId: string;
  statementSeriesId: string;
  versionNumber: number;
  supersedesSnapshotId: string | null;
  versionHistory?: z.infer<typeof ownerStatementVersionHistory>;
  correctionReason: string | null;
  finalizedAt: string;
  sha256Hex: string;
  ownerPayableMinor: number;
  remittances: OwnerRemittance[];
  snapshot: {
    ownerName: string;
    propertyName: string;
    periodStart: string;
    periodEnd: string;
    currencyCode: string;
    incomeMinor: number;
    expenseMinor: number;
    managementFeeMinor: number;
    netOwnerPositionMinor: number;
    sourceEntryCount: number;
    sourceTransactionCount: number;
    lines: OwnerStatementLine[];
  };
};

const previewSummary: OwnerStatementSummary = {
  statementSnapshotId: "e0000000-0000-4000-8000-000000000001",
  statementSeriesId: "e1000000-0000-4000-8000-000000000001",
  versionNumber: 1,
  ownerEntityId: "d1000000-0000-4000-8000-000000000001",
  ownerName: "Maple Court Holdings",
  propertyId: "e2000000-0000-4000-8000-000000000001",
  propertyName: "Maple Court",
  periodStart: "2026-06-01",
  periodEnd: "2026-06-30",
  currencyCode: "USD",
  incomeMinor: 925000,
  expenseMinor: 126500,
  managementFeeMinor: 74000,
  netOwnerPositionMinor: 724500,
  remittedMinor: 250000,
  ownerPayableMinor: 474500,
  finalizedAt: "2026-07-05T15:30:00Z",
  sha256Hex: "a".repeat(64),
};

const previewContext: OperatorOwnerStatementContext = {
  settlementOnly: false,
  settlementVerificationRequired: false,
  organizationId: "d0000000-0000-4000-8000-000000000001",
  ownerEntityId: previewSummary.ownerEntityId,
  ownerName: previewSummary.ownerName,
  email: "owner@maplecourt.example",
  invitationState: "not_invited",
  invitationDelivery: null,
  propertyId: previewSummary.propertyId,
  propertyName: previewSummary.propertyName,
  accountingBookId: "d2000000-0000-4000-8000-000000000001",
  currencyCode: "USD",
  effectiveFrom: "2026-01-01",
  effectiveTo: null,
  ownerPayableMinor: previewSummary.ownerPayableMinor,
  evidenceDocuments: [{
    documentId: "e3000000-0000-4000-8000-000000000001",
    title: "June ACH confirmation",
    originalFilename: "june-ach-confirmation.pdf",
  }],
  remittances: [{
    remittanceId: "e4000000-0000-4000-8000-000000000001",
    publicReference: "REM-EXAMPLE00001",
    statementSnapshotId: previewSummary.statementSnapshotId,
    amountMinor: previewSummary.remittedMinor,
    currencyCode: "USD",
    paidOn: "2026-07-08",
    externalReference: "ACH-0626-0148",
    recordedAt: "2026-07-08T14:10:00Z",
    evidenceDocumentId: "e3000000-0000-4000-8000-000000000001",
  }],
  latestStatement: {
    statementSnapshotId: previewSummary.statementSnapshotId,
    statementSeriesId: previewSummary.statementSeriesId,
    periodStart: previewSummary.periodStart,
    periodEnd: previewSummary.periodEnd,
    versionNumber: previewSummary.versionNumber,
    netOwnerPositionMinor: previewSummary.netOwnerPositionMinor,
    remittedMinor: previewSummary.remittedMinor,
    availableToRemitMinor: previewSummary.ownerPayableMinor,
    finalizedAt: previewSummary.finalizedAt,
  },
};

const previewDetail: OwnerStatementDetail = {
  statementSnapshotId: previewSummary.statementSnapshotId,
  statementSeriesId: previewSummary.statementSeriesId,
  versionNumber: 1,
  supersedesSnapshotId: null,
  correctionReason: null,
  finalizedAt: previewSummary.finalizedAt,
  sha256Hex: previewSummary.sha256Hex,
  ownerPayableMinor: previewSummary.ownerPayableMinor,
  remittances: previewContext.remittances,
  snapshot: {
    ownerName: previewSummary.ownerName,
    propertyName: previewSummary.propertyName,
    periodStart: previewSummary.periodStart,
    periodEnd: previewSummary.periodEnd,
    currencyCode: previewSummary.currencyCode,
    incomeMinor: previewSummary.incomeMinor,
    expenseMinor: previewSummary.expenseMinor,
    managementFeeMinor: previewSummary.managementFeeMinor,
    netOwnerPositionMinor: previewSummary.netOwnerPositionMinor,
    sourceEntryCount: 14,
    sourceTransactionCount: 9,
    lines: [
      { accountCode: "4000", accountName: "Rental income", category: "income", amountMinor: 925000, transactionCount: 5 },
      { accountCode: "4100", accountName: "Management fee income", category: "management_fee", amountMinor: 74000, transactionCount: 1 },
      { accountCode: "5000", accountName: "Maintenance expense", category: "expense", amountMinor: 126500, transactionCount: 3 },
    ],
  },
};

const stringValue = (value: unknown) => String(value ?? "");
const nullableString = (value: unknown) => value ? String(value) : null;

function normalizeRemittance(raw: unknown): OwnerRemittance {
  const item = raw as Record<string, unknown>;
  return {
    remittanceId: stringValue(item.remittanceId),
    publicReference: stringValue(item.publicReference),
    statementSnapshotId: nullableString(item.statementSnapshotId),
    ownerEntityId: item.ownerEntityId ? stringValue(item.ownerEntityId) : undefined,
    propertyId: item.propertyId ? stringValue(item.propertyId) : undefined,
    propertyName: item.propertyName ? stringValue(item.propertyName) : undefined,
    amountMinor: Number(item.amountMinor),
    currencyCode: stringValue(item.currencyCode),
    paidOn: stringValue(item.paidOn),
    externalReference: nullableString(item.externalReference),
    recordedAt: stringValue(item.recordedAt),
    evidenceDocumentId: stringValue(item.evidenceDocumentId),
  };
}

function normalizeSummary(raw: unknown): OwnerStatementSummary {
  const item = raw as Record<string, unknown>;
  return {
    statementSnapshotId: stringValue(item.statementSnapshotId),
    statementSeriesId: stringValue(item.statementSeriesId),
    versionNumber: Number(item.versionNumber),
    ownerEntityId: stringValue(item.ownerEntityId),
    ownerName: stringValue(item.ownerName),
    propertyId: stringValue(item.propertyId),
    propertyName: stringValue(item.propertyName),
    periodStart: stringValue(item.periodStart),
    periodEnd: stringValue(item.periodEnd),
    currencyCode: stringValue(item.currencyCode),
    incomeMinor: Number(item.incomeMinor),
    expenseMinor: Number(item.expenseMinor),
    managementFeeMinor: Number(item.managementFeeMinor),
    netOwnerPositionMinor: Number(item.netOwnerPositionMinor),
    remittedMinor: Number(item.remittedMinor),
    ownerPayableMinor: Number(item.ownerPayableMinor),
    finalizedAt: stringValue(item.finalizedAt),
    sha256Hex: stringValue(item.sha256Hex),
  };
}

function normalizeContext(raw: unknown): OperatorOwnerStatementContext {
  const item = raw as Record<string, unknown>;
  const latest = item.latestStatement as Record<string, unknown> | null;
  const evidenceDocuments = Array.isArray(item.evidenceDocuments) ? item.evidenceDocuments : [];
  const remittances = Array.isArray(item.remittances) ? item.remittances : [];
  return {
    organizationId: stringValue(item.organizationId),
    settlementOnly: item.settlementOnly === true,
    settlementVerificationRequired: item.settlementVerificationRequired === true,
    ownerEntityId: stringValue(item.ownerEntityId),
    ownerName: stringValue(item.ownerName),
    email: nullableString(item.email),
    invitationState: item.invitationState === "active" ? "active" : item.invitationState === "invited" ? "invited" : "not_invited",
    // Filled in by the caller, which resolves it in one query for the whole workspace rather than
    // per row. Absent here so the normalizer stays a pure shape coercion.
    invitationDelivery: null,
    propertyId: stringValue(item.propertyId),
    propertyName: stringValue(item.propertyName),
    accountingBookId: stringValue(item.accountingBookId),
    currencyCode: stringValue(item.currencyCode),
    effectiveFrom: stringValue(item.effectiveFrom),
    effectiveTo: nullableString(item.effectiveTo),
    ownerPayableMinor: Number(item.ownerPayableMinor),
    evidenceDocuments: evidenceDocuments.map((rawDocument) => {
      const document = rawDocument as Record<string, unknown>;
      return {
        documentId: stringValue(document.documentId),
        title: stringValue(document.title),
        originalFilename: stringValue(document.originalFilename),
      };
    }),
    remittances: remittances.map(normalizeRemittance),
    latestStatement: latest ? {
      statementSnapshotId: stringValue(latest.statementSnapshotId),
      statementSeriesId: stringValue(latest.statementSeriesId),
      periodStart: stringValue(latest.periodStart),
      periodEnd: stringValue(latest.periodEnd),
      versionNumber: Number(latest.versionNumber),
      netOwnerPositionMinor: Number(latest.netOwnerPositionMinor),
      remittedMinor: Number(latest.remittedMinor),
      availableToRemitMinor: Number(latest.availableToRemitMinor),
      finalizedAt: stringValue(latest.finalizedAt),
    } : null,
  };
}

function normalizeDetail(raw: unknown): OwnerStatementDetail {
  const item = raw as Record<string, unknown>;
  const snapshot = item.snapshot as Record<string, unknown>;
  const lines = Array.isArray(snapshot.lines) ? snapshot.lines : [];
  const remittances = Array.isArray(item.remittances) ? item.remittances : [];
  const versionHistory = ownerStatementVersionHistory.safeParse(item.versionHistory);
  return {
    statementSnapshotId: stringValue(item.statementSnapshotId),
    statementSeriesId: stringValue(item.statementSeriesId),
    versionNumber: Number(item.versionNumber),
    supersedesSnapshotId: nullableString(item.supersedesSnapshotId),
    versionHistory: versionHistory.success ? versionHistory.data : undefined,
    correctionReason: nullableString(item.correctionReason),
    finalizedAt: stringValue(item.finalizedAt),
    sha256Hex: stringValue(item.sha256Hex),
    ownerPayableMinor: Number(item.ownerPayableMinor),
    remittances: remittances.map(normalizeRemittance),
    snapshot: {
      ownerName: stringValue(snapshot.ownerName),
      propertyName: stringValue(snapshot.propertyName),
      periodStart: stringValue(snapshot.periodStart),
      periodEnd: stringValue(snapshot.periodEnd),
      currencyCode: stringValue(snapshot.currencyCode),
      incomeMinor: Number(snapshot.incomeMinor),
      expenseMinor: Number(snapshot.expenseMinor),
      managementFeeMinor: Number(snapshot.managementFeeMinor),
      netOwnerPositionMinor: Number(snapshot.netOwnerPositionMinor),
      sourceEntryCount: Number(snapshot.sourceEntryCount),
      sourceTransactionCount: Number(snapshot.sourceTransactionCount),
      lines: lines.map((line) => {
        const value = line as Record<string, unknown>;
        return {
          accountCode: stringValue(value.accountCode),
          accountName: stringValue(value.accountName),
          category: stringValue(value.category) as OwnerStatementLine["category"],
          amountMinor: Number(value.amountMinor),
          transactionCount: Number(value.transactionCount),
        };
      }),
    },
  };
}

export async function getOwnerStatementWorkspace(): Promise<{ mode: DataMode; items: OwnerStatementSummary[]; remittances: OwnerRemittance[]; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", items: [previewSummary], remittances: previewContext.remittances };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_owner_statement_workspace");
    if (error || !data) throw error ?? new Error("Owner statements are unavailable.");
    const items = (data as Record<string, unknown>).items;
    const remittances = (data as Record<string, unknown>).remittances;
    return {
      mode: "ready",
      items: Array.isArray(items) ? items.map(normalizeSummary) : [],
      remittances: Array.isArray(remittances) ? remittances.map(normalizeRemittance) : [],
    };
  } catch {
    return { mode: "error", items: [], remittances: [], requestId: crypto.randomUUID() };
  }
}

export async function getOperatorOwnerStatementWorkspace(organizationId: string | null): Promise<{ mode: DataMode; owners: OperatorOwnerStatementContext[]; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", owners: [previewContext] };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_owner_statement_workspace", { p_organization_id: organizationId });
    if (error || !data) throw error ?? new Error("Owner statement preparation is unavailable.");
    const owners = (data as Record<string, unknown>).owners;
    const contexts = Array.isArray(owners) ? owners.map(normalizeContext) : [];
    // Whether each pending invitation's EMAIL left, resolved once for the workspace. "Invited" says a
    // record exists; this says whether the message that makes it usable reached a transport.
    const delivery = organizationId ? await getRelationshipInvitationDelivery(supabase, organizationId) : null;
    return {
      mode: "ready",
      owners: contexts.map((context) => ({
        ...context,
        invitationDelivery: context.invitationState === "invited"
          ? delivery?.get(context.ownerEntityId) ?? "unknown"
          : null,
      })),
    };
  } catch {
    return { mode: "error", owners: [], requestId: crypto.randomUUID() };
  }
}

export async function getOperatorOwnerStatementPreparationPage(organizationId: string | null, after: PreparationCursor | null): Promise<
  PreparationPage & { mode: DataMode; requestId?: string }
> {
  if (!getPublicSupabaseConfig()) {
    const preview = preparationRowSchema.parse({ ...previewContext, inviteHere: true });
    return { ...emptyPreparation, mode: "setup", total: 1, items: after ? [] : [preview], invalidCursor: Boolean(after) };
  }
  if (!organizationId) return { ...emptyPreparation, mode: "error" };

  try {
    const { data, error } = await (await createClient()).rpc("get_operator_owner_statement_preparation_page", {
      p_organization_id: organizationId, p_after_property_id: after?.propertyId ?? null,
      p_after_owner_entity_id: after?.ownerEntityId ?? null, p_limit: preparationPageSize,
    });
    if (error) throw error;
    const page = preparationPageSchema.parse(data);
    const last = page.items.at(-1);
    if (page.items.some((row) => row.organizationId !== organizationId.toLowerCase())
      || (page.next && (page.items.length !== preparationPageSize || !last
        || ownerStatementPreparationAnchor(page.next) !== ownerStatementPreparationAnchor(last)))) {
      throw new Error("Invalid owner statement preparation page.");
    }
    return { ...page, mode: "ready" };
  } catch {
    return { ...emptyPreparation, mode: "error", requestId: crypto.randomUUID() };
  }
}

/**
 * The owner's portal-invitation row, if this operator can invite them. Only the preparation list knows
 * invitation state (and marks one property per owner as the place to invite), so walk it. Pilot
 * portfolios fit in a page or two; the walk is capped so a huge book never stalls the owner page.
 */
export async function findOwnerPortalInvitation(organizationId: string | null, ownerEntityId: string) {
  let after: PreparationCursor | null = null;
  for (let pageNumber = 0; pageNumber < 8; pageNumber += 1) {
    const page = await getOperatorOwnerStatementPreparationPage(organizationId, after);
    if (page.mode !== "ready") return null;
    const row = page.items.find((item) => item.ownerEntityId === ownerEntityId.toLowerCase() && item.inviteHere && !item.settlementOnly);
    if (row) return row;
    if (!page.next) return null;
    after = page.next;
  }
  return null;
}

export async function getOperatorOwnerStatementContext(organizationId: string | null, ownerEntityId: string, propertyId: string | undefined): Promise<{
  mode: DataMode; owner?: OperatorOwnerStatementContext; requestId?: string;
}> {
  if (!getPublicSupabaseConfig()) {
    const matches = ownerEntityId === previewContext.ownerEntityId && propertyId === previewContext.propertyId;
    return { mode: "setup", owner: matches ? { ...previewContext, remittances: previewContext.remittances.slice(0, 5) } : undefined };
  }
  if (!organizationId) return { mode: "error" };
  const ownerId = z.uuid().safeParse(ownerEntityId);
  const siteId = z.uuid().safeParse(propertyId);
  if (!ownerId.success || !siteId.success) return { mode: "ready" };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_owner_statement_context", {
      p_organization_id: organizationId, p_owner_entity_id: ownerId.data, p_property_id: siteId.data,
    });
    if (error) throw error;
    if (!data) return { mode: "ready" };
    const owner = normalizeContext(data);
    if (owner.organizationId !== organizationId || owner.ownerEntityId !== ownerId.data.toLowerCase()
      || owner.propertyId !== siteId.data.toLowerCase() || !z.uuid().safeParse(owner.accountingBookId).success) return { mode: "ready" };
    return { mode: "ready", owner };
  } catch { return { mode: "error", requestId: crypto.randomUUID() }; }
}

export async function getOwnerStatementDetail(statementSnapshotId: string): Promise<{ mode: DataMode; item?: OwnerStatementDetail; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", item: previewDetail };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_owner_statement_detail", {
      p_statement_snapshot_id: statementSnapshotId,
    });
    if (error?.code === "P0002" && error.message === "OWNER_STATEMENT_NOT_FOUND") return { mode: "ready" };
    if (error || !data) throw error ?? new Error("Owner statement detail is unavailable.");
    return { mode: "ready", item: normalizeDetail(data) };
  } catch {
    return { mode: "error", requestId: crypto.randomUUID() };
  }
}

export async function getOwnerRemittanceStatementSeries(
  owner: Pick<OperatorOwnerStatementContext, "organizationId" | "ownerEntityId" | "propertyId" | "accountingBookId">,
  selectedId: string | null,
  afterId: string | null,
): Promise<OwnerRemittanceStatementSeries> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_owner_remittance_statement_series", {
      p_organization_id: owner.organizationId,
      p_owner_entity_id: owner.ownerEntityId,
      p_property_id: owner.propertyId,
      p_accounting_book_id: owner.accountingBookId,
      p_selected_id: selectedId,
      p_after_id: afterId,
      p_limit: 20,
    });
    if (error?.code === "22023" && error.message === "INVALID_OWNER_REMITTANCE_SERIES_CURSOR") return { mode: "cursorUnavailable" };
    if (error) return { mode: "unavailable" };
    const series = remittanceSeriesSchema.safeParse(data);
    return series.success ? { mode: "ready", ...series.data } : { mode: "unavailable" };
  } catch {
    return { mode: "unavailable" };
  }
}
