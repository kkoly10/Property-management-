import "server-only";

import { z } from "zod";

import { getPublicSupabaseConfig } from "@/lib/supabase/config";
import { createClient } from "@/lib/supabase/server";
import type { DataMode } from "@/lib/data/maintenance";

const announcementAudience = z.enum(["organization_residents", "property_residents", "selected_tenancies", "owners"]);
const announcementStatus = z.enum(["draft", "scheduled", "publishing", "published", "canceled"]);
const dateTime = z.iso.datetime({ offset: true });
const announcementSummary = z.object({
  announcementId: z.uuid(),
  organizationId: z.uuid(),
  propertyId: z.uuid().nullable(),
  propertyName: z.string().nullable(),
  title: z.string(),
  locale: z.string(),
  audienceType: announcementAudience,
  status: announcementStatus,
  deliveryCount: z.number().int().nonnegative(),
  publishedAt: dateTime.nullable(),
  updatedAt: dateTime,
  version: z.number().int().positive(),
});
const announcementDetail = announcementSummary.extend({ bodyText: z.string() });
const announcementProperty = z.object({ organizationId: z.uuid(), propertyId: z.uuid(), propertyName: z.string() });
const announcementTenancy = announcementProperty.extend({ tenancyId: z.uuid(), unitCode: z.string(), householdName: z.string() });
const composerOptions = z.object({ properties: z.array(announcementProperty), tenancies: z.array(announcementTenancy) });

export const operatorAnnouncementViews = z.enum(["all", "pending", "history"]);
export type OperatorAnnouncementView = z.infer<typeof operatorAnnouncementViews>;
export type AnnouncementAudience = z.infer<typeof announcementAudience>;
export type OperatorAnnouncement = z.infer<typeof announcementSummary>;
export type AnnouncementProperty = z.infer<typeof announcementProperty>;
export type AnnouncementTenancy = z.infer<typeof announcementTenancy>;

const cursorSchema = announcementSummary.pick({ announcementId: true, updatedAt: true });
type AnnouncementCursor = z.infer<typeof cursorSchema>;
const pageSize = 25;
const announcementPage = z.object({
  summary: z.object({ all: z.number().int().nonnegative(), pending: z.number().int().nonnegative(), history: z.number().int().nonnegative() }),
  items: z.array(announcementSummary).max(pageSize),
  nextCursor: cursorSchema.nullable(),
  invalidCursor: z.boolean(),
});

export function announcementCursor(value: unknown, view: OperatorAnnouncementView): AnnouncementCursor | null {
  if (typeof value !== "string" || !value.startsWith(view + ".")) return null;
  const token = value.slice(view.length + 1);
  const parsed = cursorSchema.safeParse({ announcementId: token.slice(0, 36), updatedAt: token.slice(37) });
  return token[36] === "." && parsed.success ? parsed.data : null;
}

export function announcementCursorToken(cursor: AnnouncementCursor) {
  return `${cursor.announcementId}.${cursor.updatedAt}`;
}

export type RecipientAnnouncement = {
  announcementId: string;
  deliveryId: string;
  propertyId: string | null;
  propertyName: string | null;
  title: string;
  bodyText: string;
  locale: string;
  audienceType: AnnouncementAudience;
  deliveryStatus: string;
  deliveredAt: string | null;
  publishedAt: string;
};

const previewProperty: AnnouncementProperty = {
  organizationId: "10000000-0000-4000-8000-000000000001",
  propertyId: "20000000-0000-4000-8000-000000000002",
  propertyName: "Maple Court",
};
const previewBody = "Water service will be paused Tuesday from 10 AM until noon.";
const previewSummary: OperatorAnnouncement = {
  announcementId: "a0000000-0000-4000-8000-000000000001",
  ...previewProperty,
  title: "Water service notice",
  locale: "en-US",
  audienceType: "property_residents",
  status: "published",
  deliveryCount: 24,
  publishedAt: "2026-07-24T15:00:00Z",
  updatedAt: "2026-07-24T15:00:00Z",
  version: 2,
};

const nullableString = (value: unknown) => value === null || value === undefined ? null : String(value);
const list = (data: unknown, key: string) => {
  const value = (data as Record<string, unknown> | null)?.[key];
  return Array.isArray(value) ? value : [];
};

function normalizeRecipientAnnouncement(value: unknown): RecipientAnnouncement {
  const item = value as Record<string, unknown>;
  return {
    announcementId: String(item.announcementId),
    deliveryId: String(item.deliveryId),
    propertyId: nullableString(item.propertyId),
    propertyName: nullableString(item.propertyName),
    title: String(item.title),
    bodyText: String(item.bodyText),
    locale: String(item.locale),
    audienceType: String(item.audienceType) as AnnouncementAudience,
    deliveryStatus: String(item.deliveryStatus),
    deliveredAt: nullableString(item.deliveredAt),
    publishedAt: String(item.publishedAt),
  };
}

const emptyPage = { summary: { all: 0, pending: 0, history: 0 }, items: [], nextCursor: null, invalidCursor: false };

export async function getOperatorAnnouncementPage(
  organizationId: string | null, view: OperatorAnnouncementView, after: AnnouncementCursor | null
): Promise<{ mode: DataMode; requestId?: string } & z.infer<typeof announcementPage>> {
  if (!getPublicSupabaseConfig()) return {
    ...emptyPage, mode: "setup", summary: { all: 1, pending: 0, history: 1 },
    items: view === "pending" || after ? [] : [previewSummary], invalidCursor: Boolean(after),
  };
  if (!organizationId) return { ...emptyPage, mode: "error" };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_announcement_page", {
      p_organization_id: organizationId, p_view: view, p_after_id: after?.announcementId ?? null,
      p_after_updated_at: after?.updatedAt ?? null, p_limit: pageSize,
    });
    if (error) throw error;
    const result = announcementPage.parse(data);
    const last = result.items.at(-1);
    if (result.items.some((item) => item.organizationId !== organizationId)
      || (result.nextCursor && (last?.announcementId !== result.nextCursor.announcementId || last?.updatedAt !== result.nextCursor.updatedAt))) {
      throw new Error("Invalid announcement page.");
    }
    return { ...result, mode: "ready" };
  } catch {
    return { ...emptyPage, mode: "error", requestId: crypto.randomUUID() };
  }
}

export async function getOperatorAnnouncementDetail(organizationId: string | null, id: string): Promise<{
  mode: DataMode; item: z.infer<typeof announcementDetail> | null; requestId?: string;
}> {
  if (!z.uuid().safeParse(id).success) return { mode: "ready", item: null };
  if (!getPublicSupabaseConfig()) return { mode: "setup", item: id === previewSummary.announcementId
    ? { ...previewSummary, bodyText: previewBody } : null };
  if (!organizationId) return { mode: "ready", item: null };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_announcement_detail", {
      p_organization_id: organizationId, p_announcement_id: id,
    });
    if (error) throw error;
    const item = announcementDetail.nullable().parse(data);
    if (item && (item.organizationId !== organizationId || item.announcementId !== id)) throw new Error("Invalid announcement.");
    return { mode: "ready", item };
  } catch {
    return { mode: "error", item: null, requestId: crypto.randomUUID() };
  }
}

const emptyComposer = { properties: [], tenancies: [] };

export async function getOperatorAnnouncementComposerOptions(organizationId: string | null): Promise<{
  mode: DataMode; requestId?: string;
} & z.infer<typeof composerOptions>> {
  if (!getPublicSupabaseConfig()) return {
    mode: "setup", properties: [previewProperty],
    tenancies: [{ ...previewProperty, tenancyId: "30000000-0000-4000-8000-000000000003", unitCode: "101", householdName: "Jordan household" }],
  };
  if (!organizationId) return { ...emptyComposer, mode: "error" };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_operator_announcement_composer_options", { p_organization_id: organizationId });
    if (error) throw error;
    const result = composerOptions.parse(data);
    if (result.properties.some((item) => item.organizationId !== organizationId)
      || result.tenancies.some((item) => item.organizationId !== organizationId)) {
      throw new Error("Invalid announcement composer options.");
    }
    return { ...result, mode: "ready" };
  } catch {
    return { ...emptyComposer, mode: "error", requestId: crypto.randomUUID() };
  }
}

export async function getRecipientAnnouncementWorkspace(): Promise<{
  mode: DataMode;
  items: RecipientAnnouncement[];
  requestId?: string;
}> {
  if (!getPublicSupabaseConfig()) {
    return {
      mode: "setup",
      items: [{
        announcementId: previewSummary.announcementId,
        deliveryId: "b0000000-0000-4000-8000-000000000001",
        propertyId: previewSummary.propertyId,
        propertyName: previewSummary.propertyName,
        title: previewSummary.title,
        bodyText: previewBody,
        locale: previewSummary.locale,
        audienceType: previewSummary.audienceType,
        deliveryStatus: "delivered",
        deliveredAt: previewSummary.publishedAt,
        publishedAt: previewSummary.publishedAt!,
      }],
    };
  }
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("get_recipient_announcement_workspace");
    if (error || !data) throw error ?? new Error("Announcements are unavailable.");
    return { mode: "ready", items: list(data, "items").map(normalizeRecipientAnnouncement) };
  } catch {
    return { mode: "error", items: [], requestId: crypto.randomUUID() };
  }
}
