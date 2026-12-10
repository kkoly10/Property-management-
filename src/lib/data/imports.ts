import "server-only";
import { z } from "zod";
import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";

export type ImportTotals = { rows: number; valid: number; warnings: number; errors: number; creates: number; updates: number; skips: number };
export type ImportError = { row: number; field?: string; code: string; message: string };
export type ImportJobListItem = {
  id: string; importType: string; status: string; sourceDocumentId: string; sourceTitle: string;
  createdAt: string; committedAt: string | null; totals: ImportTotals;
};
const importSourceDocument = z.object({
  id: z.uuid(), title: z.string(), filename: z.string(), versionId: z.uuid(), versionNumber: z.int().positive(),
});
const importSourcePage = z.object({ items: z.array(importSourceDocument), nextId: z.uuid().nullable(), invalidCursor: z.boolean() });
export type ImportSourceDocument = z.infer<typeof importSourceDocument>;
export type ImportSourcePage = z.infer<typeof importSourcePage> & {
  mode: "setup" | "ready" | "error"; organizationId: string | null;
};
export type ImportCenterState = {
  mode: "setup" | "ready" | "error"; organizationId: string | null;
  jobs: ImportJobListItem[]; requestId?: string;
};
export type ImportJobDetail = {
  id: string; organizationId: string; importType: string; status: string; sourceDocumentId: string;
  sourceDocumentVersionId: string | null;
  sourceTitle: string; sourceHeaders: string[]; mapping: { columns?: Record<string, string>; options?: { dedupeMode: "strict" | "review"; dateLocale: string } };
  summary: { totals?: ImportTotals; errors?: ImportError[]; validationHash?: string; commitResponse?: { committed: Record<string, number>; reportDocumentId: string } };
  validationHash: string | null; errorMessage: string | null; createdAt: string; committedAt: string | null;
  rows: Array<{ row: number; source: Record<string, string>; errors: ImportError[]; action: string | null }>;
};

const emptyTotals: ImportTotals = { rows: 0, valid: 0, warnings: 0, errors: 0, creates: 0, updates: 0, skips: 0 };

const previewOrganizationId = "20000000-0000-4000-8000-000000000002";
const previewImportSource = {
  id: "91000000-0000-4000-8000-000000000001", title: "Portfolio template — July", filename: "portfolio-july.csv",
  versionId: "91000000-0000-4000-8000-000000000002", versionNumber: 1,
};

export async function getImportSourcePage(
  organizationId: string | null, afterId: string | null, documentId: string | null,
): Promise<ImportSourcePage> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", organizationId: previewOrganizationId,
    items: afterId || (documentId && documentId !== previewImportSource.id) ? [] : [previewImportSource],
    nextId: null, invalidCursor: Boolean(afterId),
  };
  const unavailable: ImportSourcePage = { mode: "error", organizationId: null, items: [], nextId: null, invalidCursor: false };
  if (!organizationId) return unavailable;

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_import_source_page", {
      p_organization_id: organizationId, p_after_id: afterId, p_document_id: documentId, p_limit: 25,
    });
    if (error) return unavailable;
    const sourcePage = importSourcePage.safeParse(data);
    return sourcePage.success ? { mode: "ready", organizationId, ...sourcePage.data } : unavailable;
  } catch {
    return unavailable;
  }
}

async function getDownloadableImportSourceVersion(
  supabase: Awaited<ReturnType<typeof createClient>>,
  job: Pick<ImportJobDetail, "id" | "organizationId" | "sourceDocumentId">,
) {
  // The job detail RPC has already authorized the read. Use the same authenticated client and RLS
  // for the immutable version binding and its current download availability.
  const { data: stored, error: storedError } = await supabase.from("import_jobs").select("source_document_version_id")
    .eq("id", job.id).eq("organization_id", job.organizationId).eq("source_document_id", job.sourceDocumentId).maybeSingle();
  const versionId = z.uuid().safeParse(stored?.source_document_version_id);
  if (storedError || !versionId.success) return null;

  const { data: version, error: versionError } = await supabase.from("document_versions").select("id")
    .eq("id", versionId.data).eq("organization_id", job.organizationId).eq("document_id", job.sourceDocumentId)
    .eq("upload_status", "clean").maybeSingle();
  return !versionError && version?.id === versionId.data ? versionId.data : null;
}

export async function getImportCenterState(organizationId: string | null): Promise<ImportCenterState> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", organizationId: previewOrganizationId,
    jobs: [{ id: "preview-import", importType: "portfolio", status: "mapping", sourceDocumentId: "preview-source", sourceTitle: "Portfolio template — July", createdAt: new Date().toISOString(), committedAt: null, totals: { rows: 100, valid: 98, warnings: 0, errors: 2, creates: 126, updates: 0, skips: 0 } }],
  };
  // No context, no data. This fetcher already scoped its queries, but it PICKED the organization
  // itself with `order(created_at).limit(1)`; the active context now decides, so the page's offer and
  // its action always name the same tenant.
  if (!organizationId) return { mode: "error", organizationId: null, jobs: [] };

  try {
    const supabase = await createClient();

    const [{ data: jobs, error: jobError }, { data: documents, error: documentError }] = await Promise.all([
      supabase.from("import_jobs").select("id,import_type,status,source_document_id,summary,created_at,committed_at")
        .eq("organization_id", organizationId).order("created_at", { ascending: false }),
      supabase.from("documents").select("id,title,property_id")
        .eq("organization_id", organizationId).is("property_id", null).order("created_at", { ascending: false }),
    ]);
    if (jobError || documentError) throw jobError ?? documentError;
    const titles = new Map((documents ?? []).map((document) => [document.id, document.title]));
    return {
      mode: "ready", organizationId,
      jobs: (jobs ?? []).map((job) => ({
        id: job.id, importType: job.import_type, status: job.status, sourceDocumentId: job.source_document_id,
        sourceTitle: titles.get(job.source_document_id) ?? "Portfolio source", createdAt: job.created_at,
        committedAt: job.committed_at, totals: (job.summary as { totals?: ImportTotals } | null)?.totals ?? emptyTotals,
      })),
    };
  } catch {
    return { mode: "error", organizationId: null, jobs: [], requestId: crypto.randomUUID() };
  }
}

export async function getImportJobDetail(organizationId: string | null, importJobId: string): Promise<{ mode: "setup" | "ready" | "error"; job: ImportJobDetail | null; requestId?: string }> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup",
    job: {
      id: importJobId, organizationId: "20000000-0000-4000-8000-000000000002", importType: "portfolio", status: "mapping",
      sourceDocumentId: "preview-source", sourceDocumentVersionId: null, sourceTitle: "Portfolio template — July",
      sourceHeaders: ["Property Name","Property Type","Address","City","State","Postal","Country","Time Zone","Unit","Unit Type","Beds","Baths","Sq Ft"],
      mapping: {}, summary: { totals: { rows: 3, valid: 0, warnings: 0, errors: 0, creates: 0, updates: 0, skips: 0 } },
      validationHash: null, errorMessage: null, createdAt: new Date().toISOString(), committedAt: null,
      rows: [
        { row: 1, source: { "Property Name":"Maple Court", Unit:"101", Address:"100 Maple Street" }, errors: [], action: null },
        { row: 2, source: { "Property Name":"Maple Court", Unit:"102", Address:"100 Maple Street" }, errors: [], action: null },
        { row: 3, source: { "Property Name":"Oak House", Unit:"", Address:"42 Oak Avenue" }, errors: [], action: null },
      ],
    },
  };
  try {
    const supabase = await createClient();
    const detail = organizationId
      ? await supabase.rpc("get_import_job_detail", { p_organization_id: organizationId, p_import_job_id: importJobId })
      : await supabase.rpc("get_import_job_detail", { p_import_job_id: importJobId });
    if (detail.error || !detail.data) return { mode: "ready", job: null };
    const raw = detail.data as Omit<ImportJobDetail, "sourceTitle" | "sourceHeaders" | "sourceDocumentVersionId">;
    const [{ data: source }, sourceDocumentVersionId] = await Promise.all([
      supabase.from("documents").select("title").eq("id", raw.sourceDocumentId).eq("organization_id", raw.organizationId).maybeSingle(),
      getDownloadableImportSourceVersion(supabase, raw),
    ]);
    return {
      mode: "ready",
      job: { ...raw, sourceDocumentVersionId, sourceTitle: source?.title ?? "Portfolio source", sourceHeaders: (raw.summary as { sourceHeaders?: string[] }).sourceHeaders ?? [] },
    };
  } catch {
    return { mode: "error", job: null, requestId: crypto.randomUUID() };
  }
}

const importCancellation = z.object({
  status: z.string(), assisted: z.boolean(), canceledAt: z.iso.datetime({ offset: true }).nullable(),
  revision: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
});

export async function getImportCancellation(organizationId: string, importJobId: string) {
  try {
    const { data, error } = await (await createClient()).rpc("get_import_job_cancellation", {
      p_organization_id: organizationId, p_import_job_id: importJobId,
    });
    if (error?.message === "MFA_REQUIRED") return { mode: "mfa" } as const;
    const result = importCancellation.safeParse(data);
    return !error && result.success ? { mode: "ready", review: result.data } as const : null;
  } catch {
    return null;
  }
}
