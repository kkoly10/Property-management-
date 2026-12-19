import "server-only";

import { createHash } from "node:crypto";
import { z } from "zod";
import { getActiveOrganizationId } from "@/lib/organization/context";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import { scopedOptionPageSize } from "@/lib/validation/scoped-options";
import { parseStandaloneAgreementOptionsPage, type StandaloneAgreementOptionKind, type StandaloneAgreementOptionsInput,
  type StandaloneAgreementOptionsPage,
} from "@/lib/validation/standalone-agreement-options";

export type AgreementSurface = "operator" | "participant";

const digest = z.string().regex(/^[0-9a-f]{64}$/);
const summarySchema = z.object({
  agreementId: z.uuid(),
  sourceVersionId: z.uuid(),
  sourceSha256: digest,
  title: z.string(),
  propertyLabel: z.string(),
  unitLabel: z.string(),
  issuedAt: z.iso.datetime({ offset: true }),
  expiresAt: z.iso.datetime({ offset: true }),
  status: z.enum(["open", "executed", "declined", "void", "expired"]),
  requiredCount: z.number().int().positive(),
  signedCount: z.number().int().nonnegative(),
  myCapacity: z.enum(["landlord", "lessee"]).nullable(),
  iSigned: z.boolean(),
  applicationLinked: z.boolean().optional(),
  tenancyStatus: z.enum(["scheduled", "active", "notice_given", "move_out_in_progress", "closed"]).nullish(),
});

export type AgreementSummary = z.infer<typeof summarySchema>;

const operatorQueueView = z.enum(["open", "history"]);
const operatorAgreementPage = z.object({
  organizationId: z.uuid(),
  view: operatorQueueView,
  openTotal: z.number().int().nonnegative(),
  historyTotal: z.number().int().nonnegative(),
  items: z.array(summarySchema).max(20),
  nextId: z.uuid().nullable(),
});
const participantAgreementPage = z.object({
  items: z.array(summarySchema.extend({ myCapacity: z.enum(["landlord", "lessee"]) })).max(20),
  nextId: z.uuid().nullable(),
});

export type OperatorAgreementQueueInput = { view: z.infer<typeof operatorQueueView>; afterId: string | null };

export const agreementArtifactsSchema = z.object({
  source: z.object({
    bucket: z.literal("private-documents"),
    path: z.string().regex(/^organizations\/[0-9a-f-]+\/(property|unit)\/[0-9a-f-]+\/[0-9a-f-]+\/[A-Za-z0-9._-]+$/),
    filename: z.string().regex(/^[A-Za-z0-9._-]{1,255}$/),
    versionId: z.uuid(),
    sha256: digest,
  }).nullable(),
  evidenceText: z.string().nullable(),
  evidenceSha256: digest.nullable(),
});

export const issuedAgreementSchema = z.object({
  agreementId: z.uuid(), status: z.enum(["open", "executed", "declined", "void"]), replayed: z.boolean(),
  invitationJobIds: z.array(z.uuid()).max(8).optional(),
});
export const signedAgreementReceiptSchema = z.object({
  agreementId: z.uuid(), sourceVersionId: z.uuid(), actorId: z.uuid(),
  capacity: z.enum(["landlord", "lessee"]), signedAt: z.iso.datetime({ offset: true }),
  status: z.enum(["open", "executed", "declined", "void"]), replayed: z.boolean(),
});

export async function getAgreementSession(surface: AgreementSurface) {
  if (!getPublicSupabaseConfig()) return { mode: "setup" } as const;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return { mode: "signedOut" } as const;
  const organizationId = surface === "operator" ? await getActiveOrganizationId() : null;
  if (surface === "operator" && !organizationId) return { mode: "noWorkspace" } as const;
  return { mode: "ready", supabase, organizationId, user: data.user } as const;
}

export async function listParticipantRentalAgreements(afterId: string | null) {
  const session = await getAgreementSession("participant");
  if (session.mode !== "ready") return session;
  const { data, error } = await session.supabase.rpc("get_participant_rental_agreement_page", { p_after_agreement_id: afterId });
  if (error?.code === "PGRST202") {
    if (afterId) return { mode: "cursorUnavailable" } as const;
    const recent = await readLegacyAgreementList(session);
    return recent.mode === "ready" ? { ...recent, page: null } : recent;
  }
  if (error?.code === "P0002" && error.message === "AGREEMENT_QUEUE_CURSOR_UNAVAILABLE") return { mode: "cursorUnavailable" } as const;

  const page = participantAgreementPage.safeParse(data);
  if (error || !page.success || (page.data.nextId && page.data.nextId !== page.data.items.at(-1)?.agreementId)) {
    return { mode: "error" } as const;
  }
  return { mode: "ready", agreements: page.data.items, organizationId: null, page: page.data } as const;
}

async function readLegacyAgreementList(session: Extract<Awaited<ReturnType<typeof getAgreementSession>>, { mode: "ready" }>) {
  const { data, error } = await session.supabase.rpc("list_rental_agreements", { p_organization_id: session.organizationId });
  const agreements = z.array(summarySchema).safeParse(data);
  if (error || !agreements.success) return { mode: "error" } as const;
  return { mode: "ready", agreements: agreements.data, organizationId: session.organizationId } as const;
}

export async function listOperatorRentalAgreements(input: OperatorAgreementQueueInput) {
  const session = await getAgreementSession("operator");
  if (session.mode !== "ready") return session;
  const { organizationId, user } = session;
  const { data, error } = await session.supabase.rpc("get_operator_rental_agreement_page", {
    p_organization_id: organizationId, p_view: input.view, p_after_agreement_id: input.afterId,
  });
  if (error?.code === "PGRST202") {
    const recent = await readLegacyAgreementList(session);
    return recent.mode === "ready" ? { ...recent, actorId: user.id, queue: null } : recent;
  }
  if (error?.code === "P0002" && error.message === "AGREEMENT_QUEUE_CURSOR_UNAVAILABLE") return { mode: "cursorUnavailable" } as const;

  const queue = operatorAgreementPage.safeParse(data);
  if (error || !queue.success || queue.data.organizationId !== organizationId || queue.data.view !== input.view
    || (queue.data.nextId && queue.data.nextId !== queue.data.items.at(-1)?.agreementId)) return { mode: "error" } as const;
  return { mode: "ready", agreements: queue.data.items, organizationId, actorId: user.id, queue: queue.data } as const;
}

export async function getRentalAgreement(surface: AgreementSurface, agreementId: string) {
  const session = await getAgreementSession(surface);
  if (session.mode !== "ready") return session;
  if (!z.uuid().safeParse(agreementId).success) return { mode: "missing" } as const;
  const { data, error } = await session.supabase.rpc("get_rental_agreement", {
    p_agreement_id: agreementId, p_organization_id: session.organizationId,
  });
  const agreement = summarySchema.safeParse(data);
  if (error?.code === "42501" || error?.code === "P0002") return { mode: "missing" } as const;
  if (error || !agreement.success || agreement.data.agreementId !== agreementId) return { mode: "error" } as const;
  return { mode: "ready", agreement: agreement.data, organizationId: session.organizationId, actorId: session.user.id } as const;
}

const filingSchema = z.object({
  agreementId: z.uuid(),
  propertyId: z.uuid(),
  unitId: z.uuid(),
  documentId: z.uuid().nullable(),
  tenancyId: z.uuid().nullable(),
  applicationId: z.uuid().nullish(),
  applicationSetupId: z.uuid().nullish(),
});

export async function getAgreementFiling(organizationId: string, agreementId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_rental_agreement_filing", {
    p_organization_id: organizationId, p_agreement_id: agreementId,
  });
  const filing = filingSchema.safeParse(data);
  return !error && filing.success ? filing.data : null;
}

const signedRentersSchema = z.object({
  agreementId: z.uuid(), propertyId: z.uuid(), unitId: z.uuid(), sourceVersionId: z.uuid(), status: z.string(),
  lessees: z.array(z.object({ name: z.string().min(1), email: z.string().min(3) })).max(8),
});
export type SignedRenters = z.infer<typeof signedRentersSchema>;

/** The renters who signed an executed agreement, for the property's managers to start tenancy setup from.
 * Null when the agreement is not executed, not readable by this account, or the read fails. */
export async function getSignedAgreementRenters(organizationId: string, agreementId: string): Promise<SignedRenters | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_rental_agreement_lessees", {
    p_organization_id: organizationId, p_agreement_id: agreementId,
  });
  const parsed = signedRentersSchema.safeParse(data);
  return !error && parsed.success && parsed.data.status === "executed" && parsed.data.lessees.length ? parsed.data : null;
}

const invitationStateSchema = z.enum(["queued", "accepted", "delivered", "delayed", "failed"]).nullable();
const invitationDeliverySchema = z.object({
  agreementId: z.uuid(),
  state: invitationStateSchema,
  reissue: z.object({ unitId: z.uuid(), applicationId: z.uuid() }).nullable(),
  resendEligible: z.boolean().optional(),
  additional: z.array(z.object({
    slotId: z.uuid(),
    email: z.email(),
    state: invitationStateSchema,
    resendEligible: z.boolean(),
  })).max(8).optional(),
});

export async function getAgreementInvitationDelivery(organizationId: string, agreementId: string) {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_rental_agreement_invitation_delivery", {
      p_organization_id: organizationId, p_agreement_id: agreementId,
    });
    const result = invitationDeliverySchema.safeParse(data);
    return !error && result.success && result.data.agreementId === agreementId ? result.data : null;
  } catch {
    return null;
  }
}

const applicationSigningSetupSchema = z.object({
  applicationId: z.uuid(),
  applicationVersion: z.number().int().positive(),
  setupId: z.uuid(),
  setupRevision: z.number().int().positive(),
  unitId: z.uuid(),
  name: z.string(),
  email: z.string(),
  requiredRenterEmails: z.array(z.string()).max(12).optional(),
  agreementId: z.uuid().nullable(),
  terms: z.object({
    startDate: z.string(), endDate: z.string(), rentAmount: z.string(), rentFrequency: z.string(),
    firstChargeDueDate: z.string(), openingBalance: z.string(), currency: z.enum(["USD", "CAD", "MXN"]),
  }),
});
export type ApplicationSigningSetup = z.infer<typeof applicationSigningSetupSchema>;

export async function getRentalApplicationSigningSetup(applicationId: string, unitId: string) {
  const session = await getAgreementSession("operator");
  if (session.mode !== "ready" || !session.organizationId) return { mode: "unavailable" } as const;
  const { data, error } = await session.supabase.rpc("get_rental_application_signing_setup", {
    p_organization_id: session.organizationId, p_application_id: applicationId,
  });
  if (error?.code === "42501" || error?.code === "P0002") return { mode: "missing" } as const;
  const setup = applicationSigningSetupSchema.safeParse(data);
  if (error || !setup.success) return { mode: "error" } as const;
  if (setup.data.unitId !== unitId) return { mode: "missing" } as const;
  return { mode: "ready", setup: setup.data, organizationId: session.organizationId, actorId: session.user.id } as const;
}

const applicationAgreementSourcesSchema = z.object({
  unit: z.object({ id: z.uuid(), code: z.string(), propertyId: z.uuid(), property: z.string() }),
  documents: z.array(z.object({ id: z.uuid(), propertyId: z.uuid(), unitId: z.uuid().nullable(),
    documentId: z.uuid().optional(), title: z.string(), version: z.number().int().positive(), filename: z.string() })),
});

export async function getRentalApplicationAgreementSources(organizationId: string, applicationId: string, unitId: string) {
  const client = await createClient();
  const [sources, assurance] = await Promise.all([
    client.rpc("get_rental_application_agreement_sources", { p_organization_id: organizationId, p_application_id: applicationId }),
    client.auth.mfa.getAuthenticatorAssuranceLevel(),
  ]);
  const parsed = applicationAgreementSourcesSchema.safeParse(sources.data);
  if (sources.error || !parsed.success || parsed.data.unit.id !== unitId) return null;
  return { units: [parsed.data.unit], documents: parsed.data.documents, mfaVerified: !assurance.error && assurance.data.currentLevel === "aal2" };
}

export type StandaloneAgreementIssueOptionsResult<K extends StandaloneAgreementOptionKind> =
  | ({ mode: "ready" } & StandaloneAgreementOptionsPage<K>)
  | { mode: "setup" | "signedOut" | "workspaceChanged" | "mfaRequired" | "forbidden" }
  | { mode: "error"; requestId: string };

export async function getStandaloneAgreementIssueOptionsPage<K extends StandaloneAgreementOptionKind>(
  organizationId: string, input: StandaloneAgreementOptionsInput<K>,
): Promise<StandaloneAgreementIssueOptionsResult<K>> {
  try {
    const session = await getAgreementSession("operator");
    if (session.mode === "setup" || session.mode === "signedOut") return { mode: session.mode };
    if (session.mode !== "ready" || session.organizationId !== organizationId) return { mode: "workspaceChanged" };

    const { data, error } = await session.supabase.rpc("get_standalone_agreement_issue_options_page", {
      p_organization_id: session.organizationId, p_kind: input.kind, p_property_id: input.propertyId ?? null,
      p_unit_id: input.unitId ?? null, p_query: input.query?.trim() || null, p_after_id: input.afterId ?? null,
      p_selected_id: input.selectedId ?? null, p_limit: scopedOptionPageSize,
    });
    if (error?.code === "42501" || error?.code === "28000") {
      if (error.message === "MFA_REQUIRED") return { mode: "mfaRequired" };
      return { mode: error.message === "ORGANIZATION_SCOPE_DENIED" ? "workspaceChanged" : "forbidden" };
    }
    if (!error) {
      const result = parseStandaloneAgreementOptionsPage(input.kind, data);
      if (result && result.total >= result.items.length && (!result.nextId || result.nextId === result.items.at(-1)?.id)
        && (!result.selected || result.selected.id === input.selectedId)) {
        const options = result.selected ? [...result.items, result.selected] : result.items;
        const recordsInScope = options.every((option) => !("propertyId" in option) ||
          (option.propertyId === input.propertyId && (!("unitId" in option) || option.unitId === null || option.unitId === input.unitId)));
        if (recordsInScope && (!result.scopeUnavailable || !options.length)) return { mode: "ready", ...result };
      }
    }
  } catch {
    // A failed read must not return partial options from another scope.
  }
  return { mode: "error", requestId: crypto.randomUUID() };
}

const recordedSignatureSchema = z.object({
  participantId: z.uuid(), capacity: z.enum(["landlord", "lessee"]), name: z.string().min(1),
  consentVersion: z.string().min(1), signedAt: z.string().min(1),
  ipAddress: z.string().nullable().optional(), userAgent: z.string().nullable().optional(),
});
const signatureEvidenceSchema = z.object({
  schemaVersion: z.number().int().min(1), agreementId: z.uuid(), title: z.string(),
  propertyLabel: z.string(), unitLabel: z.string(), sourceVersionId: z.uuid(), sourceSha256: digest,
  issuedAt: z.string().min(1), executedAt: z.string().min(1), intent: z.string().min(1),
  signatures: z.array(recordedSignatureSchema).min(1),
  approvedTermsSha256: digest.optional(),
});
export type AgreementCertificate = z.infer<typeof signatureEvidenceSchema> & { evidenceSha256: string };
export type AgreementCertificateRead =
  | { mode: "ready" | "setup"; certificate: AgreementCertificate }
  | { mode: "signedOut" | "noWorkspace" | "missing" | "unsigned" | "error" };

const previewCertificate = (agreementId: string): AgreementCertificate => ({
  schemaVersion: 1, agreementId, title: "Residential lease", propertyLabel: "Maple Court", unitLabel: "Unit 102",
  sourceVersionId: "00000000-0000-4000-8000-000000000001", sourceSha256: "0".repeat(64),
  issuedAt: "2026-12-01T15:00:00Z", executedAt: "2026-12-02T18:30:00Z",
  intent: "I have read and agree to this document, and I intend my electronic signature to bind me to it.",
  signatures: [
    { participantId: "00000000-0000-4000-8000-000000000002", capacity: "landlord", name: "Jordan Lee", consentVersion: "1.0.0", signedAt: "2026-12-01T15:05:00Z" },
    { participantId: "00000000-0000-4000-8000-000000000003", capacity: "lessee", name: "Sam Rivera", consentVersion: "1.0.0", signedAt: "2026-12-02T18:30:00Z" },
  ],
  evidenceSha256: "0".repeat(64),
});

/**
 * The executed agreement's signature record, as a certificate a person can read and print. It is built
 * only from the stored record whose SHA-256 is re-checked here (the same check the download makes), so
 * the certificate can never show something the downloadable record does not say.
 */
export async function getAgreementCertificate(surface: AgreementSurface, agreementId: string): Promise<AgreementCertificateRead> {
  if (!getPublicSupabaseConfig()) return { mode: "setup", certificate: previewCertificate(agreementId) };
  const session = await getAgreementSession(surface);
  if (session.mode !== "ready") return { mode: session.mode === "setup" ? "error" : session.mode };
  if (!z.uuid().safeParse(agreementId).success) return { mode: "missing" };
  const { data, error } = await session.supabase.rpc("get_rental_agreement_artifacts", {
    p_agreement_id: agreementId, p_organization_id: session.organizationId,
  });
  if (error?.code === "42501" || error?.code === "P0002") return { mode: "missing" };
  const artifact = agreementArtifactsSchema.safeParse(data);
  if (error || !artifact.success) return { mode: "error" };
  const { evidenceText, evidenceSha256, source } = artifact.data;
  if (!evidenceText || !evidenceSha256) return { mode: "unsigned" };
  if (createHash("sha256").update(evidenceText, "utf8").digest("hex") !== evidenceSha256) return { mode: "error" };
  let parsed;
  try { parsed = signatureEvidenceSchema.safeParse(JSON.parse(evidenceText)); } catch { return { mode: "error" }; }
  if (!parsed.success || parsed.data.agreementId !== agreementId) return { mode: "error" };
  if (source && source.sha256 !== parsed.data.sourceSha256) return { mode: "error" };
  return { mode: "ready", certificate: { ...parsed.data, evidenceSha256 } };
}
