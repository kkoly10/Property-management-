"use client";

import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { initialActionState } from "@/lib/actions/state";
import { attachImportedAgreementAction } from "@/lib/tenancies/imported-agreement-action";

export function FileImportedAgreementForm({ organizationId, tenancyId, choices, selectedVersionId, reloadSearch }: {
  organizationId: string;
  tenancyId: string;
  choices: { versionId: string; title: string; filename: string; version: number; reviewHref?: string }[];
  selectedVersionId?: string;
  reloadSearch: string;
}) {
  const [result, action, pending] = useActionState(attachImportedAgreementAction, initialActionState);
  const [versionId, setVersionId] = useState(selectedVersionId ?? "");
  const [confirmedVersion, setConfirmedVersion] = useState<string | null>(null);
  const selected = choices.find((choice) => choice.versionId === versionId);
  const confirmed = Boolean(selected?.reviewHref && confirmedVersion === selected.versionId);
  const recovery = new URLSearchParams(reloadSearch);
  if (selected) recovery.set("agreementVersion", selected.versionId);
  const reloadHref = `/app/tenancies/${tenancyId}/move-in?${recovery}`;
  return <form action={action} className="space-y-4">
    <input type="hidden" name="organizationId" value={organizationId} />
    <input type="hidden" name="tenancyId" value={tenancyId} />
    <div className="space-y-2">
      <Label htmlFor="imported-agreement-version">Scanned signed agreement</Label>
      <NativeSelect id="imported-agreement-version" name="versionId" value={selected?.versionId ?? ""} disabled={pending} required
        onChange={(event) => { setVersionId(event.target.value); setConfirmedVersion(null); }}>
        <option value="">Choose the exact PDF version</option>
        {choices.map((choice) => <option key={choice.versionId} value={choice.versionId}>{choice.title} · v{choice.version} · {choice.filename}</option>)}
      </NativeSelect>
      {selected?.reviewHref ? <a className="inline-block text-sm font-medium underline" href={selected.reviewHref} target="_blank" rel="noopener noreferrer">
        Review selected signed PDF
      </a> : selected ? <p role="status" className="text-sm text-muted-foreground">
        The selected PDF is unavailable for review. <a href={reloadHref} className="font-medium underline">Reload agreement choices</a> or choose another copy.
      </p> : null}
    </div>
    <label className="flex items-start gap-2 text-sm">
      <input className="mt-1 h-4 w-4 shrink-0 accent-primary" type="checkbox" name="confirmed" required checked={confirmed}
        disabled={pending || !selected?.reviewHref}
        onChange={(event) => setConfirmedVersion(event.target.checked ? selected?.versionId ?? null : null)} />
      <span>I confirm this is the signed lease for the household and terms already recorded on this tenancy.</span>
    </label>
    {result.message ? <p role={result.status === "error" ? "alert" : "status"} className={result.status === "error" ? "text-sm text-destructive" : "text-sm"}>{result.message}</p> : null}
    <Button type="submit" disabled={pending || !confirmed}>{pending ? "Filing…" : "File signed PDF"}</Button>
  </form>;
}
