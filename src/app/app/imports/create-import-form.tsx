"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { LoaderCircle, Upload } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { ImportSourceDocument } from "@/lib/data/imports";
import { importTypes, type ImportType } from "@/lib/validation/imports";
import { IMPORT_COPY, importError, SPANISH_IMPORT_HINTS, SPANISH_IMPORT_TYPES } from "./import-copy";
import { importStartHref } from "./import-start-href";


/** One label and one plain-language consequence per leg, so the operator picks by outcome. */
export const IMPORT_TYPE_LABELS: Record<ImportType, string> = {
  portfolio: "Properties and units",
  combined: "Everything in one file (properties, units, and occupied leases)",
  leases: "Occupied leases onto imported units",
  residents: "Additional residents for existing households",
  opening_balances: "Opening balances for existing tenancies",
};

export const IMPORT_TYPE_HINTS: Record<ImportType, string> = {
  portfolio: "Creates empty properties and units. Import occupied leases afterward.",
  combined: "One row per occupied unit: creates the property and unit if they are new, then activates the lease with its household, tenancy, rent schedule, and balanced opening receivable.",
  leases: "Activates a lease per row on an already-imported unit: household, tenancy, rent schedule, and a balanced opening receivable.",
  residents: "Adds co-residents to the household of a tenancy that already exists. Someone already on the household is reported, not duplicated.",
  opening_balances: "Posts a balanced opening receivable for a tenancy imported without one. A tenancy that already has an opening balance is refused.",
};

export function CreateImportForm({ organizationId, sources, disabled, locale = "en-US", initialSourceId = null }: {
  organizationId: string | null; sources: ImportSourceDocument[]; disabled: boolean; locale?: AuthEntryLocale; initialSourceId?: string | null;
}) {
  const router = useRouter();
  const copy = IMPORT_COPY[locale];
  const spanish = locale === "es-MX";
  const typeLabels = spanish ? SPANISH_IMPORT_TYPES : IMPORT_TYPE_LABELS;
  const typeHints = spanish ? SPANISH_IMPORT_HINTS : IMPORT_TYPE_HINTS;
  const [pending, setPending] = useState(false);
  const [importType, setImportType] = useState<ImportType>("portfolio");
  const [choice, setChoice] = useState<{ preset: string | null; id: string } | null>(null);
  const selectedSource = sources.find(({ id }) => id === (choice?.preset === initialSourceId ? choice.id : initialSourceId));
  const [error, setError] = useState<string | null>(null);
  const [invalidSource, setInvalidSource] = useState(false);
  const feedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && spanish) feedback.current?.focus();
  }, [error, spanish]);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!organizationId || disabled || pending || !sources.length) return;
    const form = new FormData(event.currentTarget);
    const sourceDocumentId = form.get("sourceDocumentId");
    if (spanish && !sourceDocumentId) {
      setInvalidSource(true);
      setError(copy.selectSource);
      return;
    }
    setPending(true);
    setError(null);
    setInvalidSource(false);
    try {
      const response = await fetch("/api/v1/imports", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": crypto.randomUUID() },
        body: JSON.stringify({ organizationId, importType, sourceDocumentId: String(sourceDocumentId) }),
      });
      const body = await response.json() as { importJobId?: string; error?: string };
      if (!response.ok || !body.importJobId) throw new Error(body.error ?? copy.createError);
      const jobPath = `/app/imports/${body.importJobId}`;
      router.push(spanish ? `${jobPath}?lang=es-MX` : jobPath);
    } catch (caught) {
      setError(importError(locale, caught, copy.createError));
      setPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate={spanish} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="import-type">{copy.type}</Label>
        <NativeSelect id="import-type" value={importType} disabled={disabled || pending} onChange={(event) => setImportType(event.target.value as ImportType)}>
          {importTypes.map((type) => <option key={type} value={type}>{typeLabels[type]}</option>)}
        </NativeSelect>
        <p className="text-xs leading-5 text-muted-foreground">{typeHints[importType]}</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="source-document">{copy.scannedSource}</Label>
        <NativeSelect id="source-document" name="sourceDocumentId" required value={selectedSource?.id ?? ""} disabled={disabled || pending || !sources.length}
          onChange={(event) => setChoice({ preset: initialSourceId, id: event.target.value })}
          aria-invalid={invalidSource || undefined} aria-describedby={invalidSource ? "import-source-error import-source-help" : "import-source-help"}>
          <option value="" disabled>{copy.selectSource}</option>
          {sources.map((source) => <option key={source.id} value={source.id}>{source.title} — {source.filename}</option>)}
        </NativeSelect>
        <p id="import-source-help" className="text-xs leading-5 text-muted-foreground">{copy.sourceHelp}</p>
        {selectedSource ? <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs leading-5 text-muted-foreground">
          <p>{copy.sourceVersion(selectedSource.versionNumber)}</p>
          {!initialSourceId ? <Link href={importStartHref(locale, { sourceDocumentId: selectedSource.id })} className="font-semibold underline">{copy.selectedSourceLink}</Link> : null}
        </div> : null}
      </div>
      {error ? <Alert ref={feedback} tabIndex={-1} variant="destructive"><Upload aria-hidden="true" className="h-5 w-5" />
        <AlertTitle>{copy.startFailed}</AlertTitle><AlertDescription id="import-source-error">{error}</AlertDescription>
      </Alert> : null}
      <Button type="submit" disabled={disabled || pending || !sources.length} className="w-full">
        {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Upload aria-hidden="true" className="h-4 w-4" />}
        {pending ? copy.read : copy.start}
      </Button>
    </form>
  );
}
