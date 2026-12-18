"use client";

import Link from "next/link";
import { useState } from "react";
import { LoaderCircle, Megaphone, Send, X } from "lucide-react";
import { useRouter } from "next/navigation";
import type { AnnouncementAudience, AnnouncementProperty, AnnouncementTenancy, OperatorAnnouncement } from "@/lib/data/announcements";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { announcementAudienceLabels, announcementsPath } from "./announcement-metadata";
import { unitLabel } from "@/lib/format/home-label";

async function post(url: string, body: unknown, idempotencyKey = crypto.randomUUID()) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": idempotencyKey },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.error ?? "The announcement action failed.");
  return result as { announcementId: string; version: number };
}

export function AnnouncementComposer({
  properties,
  tenancies,
  disabled,
}: {
  properties: AnnouncementProperty[];
  tenancies: AnnouncementTenancy[];
  disabled: boolean;
}) {
  const router = useRouter();
  const [propertyId, setPropertyId] = useState(properties[0]?.propertyId ?? "");
  const [audienceType, setAudienceType] = useState<AnnouncementAudience>("property_residents");
  const [selectedTenancyIds, setSelectedTenancyIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [publishedId, setPublishedId] = useState<string>();
  const [error, setError] = useState<string>();
  const selectedProperty = properties.find((property) => property.propertyId === propertyId);
  const availableTenancies = tenancies.filter((tenancy) => tenancy.propertyId === propertyId);

  async function createAndPublish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProperty || busy || disabled) return;
    if (audienceType === "selected_tenancies" && selectedTenancyIds.length === 0) {
      setError("Select at least one tenancy.");
      return;
    }
    setBusy(true);
    setError(undefined);
    setPublishedId(undefined);
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      const draft = await post("/api/v1/announcements", {
        organizationId: selectedProperty.organizationId,
        propertyId: audienceType === "organization_residents" ? null : selectedProperty.propertyId,
        title: form.get("title"),
        bodyText: form.get("bodyText"),
        locale: form.get("locale"),
        audienceType,
      });
      await post(`/api/v1/announcements/${draft.announcementId}/publish`, {
        expectedVersion: draft.version,
        selectedTenancyIds: audienceType === "selected_tenancies" ? selectedTenancyIds : [],
      });
      setSelectedTenancyIds([]);
      setPublishedId(draft.announcementId);
      formElement.reset();
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The announcement could not be published.");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return <Card>
    <CardHeader>
      <CardTitle>Publish a transactional announcement</CardTitle>
      <CardDescription>Crecy records each recipient when you publish a transactional update.</CardDescription>
    </CardHeader>
    <CardContent>
      <form className="space-y-5" onSubmit={createAndPublish}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="announcement-property">Property context</Label>
            <NativeSelect id="announcement-property" value={propertyId} disabled={disabled || busy} onChange={(event) => {
              setPropertyId(event.target.value);
              setSelectedTenancyIds([]);
            }}>
              {properties.map((property) => <option key={property.propertyId} value={property.propertyId}>{property.propertyName}</option>)}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor="announcement-audience">Audience</Label>
            <NativeSelect id="announcement-audience" value={audienceType} disabled={disabled || busy} onChange={(event) => {
              setAudienceType(event.target.value as AnnouncementAudience);
              setSelectedTenancyIds([]);
            }}>
              {Object.entries(announcementAudienceLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </NativeSelect>
          </div>
        </div>
        {audienceType === "selected_tenancies" && <fieldset className="space-y-2" disabled={disabled || busy}>
          <legend className="text-sm font-medium">Select tenancies</legend>
          <div className="grid max-h-56 gap-2 overflow-y-auto rounded-xl border p-3">
            {availableTenancies.length ? availableTenancies.map((tenancy) => <label key={tenancy.tenancyId} className="flex items-center gap-3 rounded-lg p-2 text-sm hover:bg-muted">
              <input type="checkbox" checked={selectedTenancyIds.includes(tenancy.tenancyId)} onChange={(event) => {
                const checked = event.target.checked;
                setSelectedTenancyIds((current) => checked ? [...current, tenancy.tenancyId] : current.filter((id) => id !== tenancy.tenancyId));
              }} />
              <span><span className="font-medium">{tenancy.householdName}</span><span className="ml-2 text-muted-foreground">{unitLabel(tenancy.unitCode)}</span></span>
            </label>) : <p className="p-3 text-sm text-muted-foreground">No eligible tenancies are available for this property.</p>}
          </div>
        </fieldset>}
        <div className="grid gap-4 sm:grid-cols-[1fr_180px]">
          <div className="space-y-2">
            <Label htmlFor="announcement-title">Title</Label>
            <Input id="announcement-title" name="title" maxLength={200} required disabled={disabled || busy} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="announcement-locale">Locale</Label>
            <NativeSelect id="announcement-locale" name="locale" defaultValue="en-US" disabled={disabled || busy}>
              <option value="en-US">English (US)</option>
              <option value="es-MX">Español (MX)</option>
              <option value="fr-CA">Français (CA)</option>
            </NativeSelect>
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor="announcement-body">Announcement</Label>
          <Textarea id="announcement-body" name="bodyText" className="min-h-36" maxLength={20_000} required disabled={disabled || busy} />
        </div>
        {publishedId && <p role="status" className="text-sm">
          Announcement published. <Link className="font-semibold underline" href={`${announcementsPath}/${publishedId}`}>View published announcement</Link>
        </p>}
        {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
        <Button type="submit" disabled={disabled || busy || !selectedProperty}>
          {busy ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Send aria-hidden="true" className="h-4 w-4" />}
          {busy ? "Publishing…" : "Publish announcement"}
        </Button>
      </form>
    </CardContent>
  </Card>;
}

export function AnnouncementActions({ announcementId, audienceType, status, version, disabled }: Pick<
  OperatorAnnouncement, "announcementId" | "audienceType" | "status" | "version"
> & { disabled?: boolean }) {
  const router = useRouter();
  const [activeAction, setActiveAction] = useState<"publish" | "cancel">();
  const [error, setError] = useState<string>();

  if (status !== "draft" && status !== "scheduled") return null;

  async function run(action: "publish" | "cancel") {
    if (disabled || activeAction) return;
    if (action === "publish" && audienceType === "selected_tenancies") {
      setError("Selected-tenancy drafts must be recreated so the recipient selection can be reviewed.");
      return;
    }
    setActiveAction(action);
    setError(undefined);
    try {
      await post(`/api/v1/announcements/${announcementId}/${action}`, {
        expectedVersion: version,
        ...(action === "publish" ? { selectedTenancyIds: [] } : {}),
      });
      router.refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The announcement action failed.");
    } finally {
      setActiveAction(undefined);
    }
  }

  return <div className="space-y-2">
    <div className="flex flex-wrap gap-2">
      <Button type="button" size="sm" variant="outline" disabled={disabled || Boolean(activeAction)} onClick={() => run("publish")}>
        {activeAction === "publish" ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Megaphone aria-hidden="true" className="h-4 w-4" />}Publish
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={disabled || Boolean(activeAction)} onClick={() => run("cancel")}>
        {activeAction === "cancel" ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <X aria-hidden="true" className="h-4 w-4" />}Cancel
      </Button>
    </div>
    {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
  </div>;
}
