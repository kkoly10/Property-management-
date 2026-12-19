"use client";

import Link from "next/link";
import { useState } from "react";
import { ScopedOptionPicker, useScopedOptionPage } from "@/components/crecy/scoped-source-picker";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { issueAgreementAction } from "@/lib/agreements/actions";
import { normalizeStandaloneAgreementRoster, standaloneAgreementRosterMaxLength } from "@/lib/agreements/standalone-roster";
import {
  parseStandaloneAgreementOptionsPage, type StandaloneAgreementOptionKind, type StandaloneAgreementOptionsInput,
} from "@/lib/validation/standalone-agreement-options";
import { AgreementIssueTerms } from "./agreement-forms";
import { AgreementIssueFeedback, useAgreementIssue } from "./agreement-issue-recovery";
import type { AgreementSourceIds, resolveStandaloneAgreementSources } from "./standalone-agreement-sources";
import { documentUploadHref } from "@/lib/documents/upload-link";
import { usePathname } from "next/navigation";

function optionId(item: { id: string }) { return item.id; }

function updateSelectionUrl(selection: AgreementSourceIds) {
  const url = new URL(window.location.href);
  for (const [key, id] of Object.entries(selection)) {
    if (id) url.searchParams.set(key, id);
    else url.searchParams.delete(key);
  }
  window.history.replaceState(null, "", url);
}

export function StandaloneAgreementIssueForm({ initial, organizationId, actorId, agreementId }: {
  initial: Awaited<ReturnType<typeof resolveStandaloneAgreementSources>>;
  organizationId: string;
  actorId: string;
  agreementId: string;
}) {
  const issuance = useAgreementIssue(agreementId, issueAgreementAction);
  const pathname = usePathname();
  const [selection, setSelection] = useState(initial.sources);
  const [issue, setIssue] = useState(initial.issue);
  const [emails, setEmails] = useState("");
  const properties = useScopedOptionPage(initial.pages.properties, optionId);
  const units = useScopedOptionPage(initial.pages.units, optionId);
  const documents = useScopedOptionPage(initial.pages.documents, optionId);

  const property = properties.failed ? null : properties.options.find((item) => item.id === selection.propertyId);
  const unit = property && !units.failed ? units.options.find((item) => item.id === selection.unitId && item.propertyId === property.id) : null;
  const version = unit && !documents.failed ? documents.options.find((item) => item.id === selection.versionId
    && item.propertyId === unit.propertyId && (!item.unitId || item.unitId === unit.id)) : null;
  const loading = properties.loading || units.loading || documents.loading;
  const authorityKey = JSON.stringify([unit?.id, version?.id, normalizeStandaloneAgreementRoster(emails)]);
  const unavailable = issue ?? (!loading && (
    selection.propertyId && !property ? "The selected property is unavailable. Choose a property to continue."
      : selection.unitId && !unit ? "The selected rental is unavailable. Choose a rental to continue."
      : selection.versionId && !version ? "The selected agreement PDF version is unavailable. Choose the current scanned version."
      : null
  ));

  async function read<K extends StandaloneAgreementOptionKind>(input: StandaloneAgreementOptionsInput<K>, signal: AbortSignal) {
    const response = await fetch("/api/v1/rental-agreements/issue-options", {
      method: "POST", headers: { "content-type": "application/json" }, signal, body: JSON.stringify({ organizationId, ...input }),
    });
    return response.ok ? parseStandaloneAgreementOptionsPage(input.kind, await response.json()) : null;
  }

  function select(next: AgreementSourceIds) {
    setIssue(null);
    setSelection(next);
    updateSelectionUrl(next);
  }

  function changeProperty(propertyId: string) {
    select({ propertyId, unitId: "", versionId: "" });
    units.replace(null);
    documents.replace(null);
    void units.load({}, (signal) => read({ kind: "units", propertyId }, signal));
  }

  function changeUnit(unitId: string) {
    if (!property) return;
    select({ propertyId: property.id, unitId, versionId: "" });
    documents.replace(null);
    void documents.load({}, (signal) => read({ kind: "documents", propertyId: property.id, unitId }, signal));
  }

  return <form onSubmit={issuance.onSubmit} method="post" className="grid gap-4">
    <fieldset disabled={issuance.locked} className="grid min-w-0 gap-4">
      <input type="hidden" name="organizationId" value={organizationId} />
      <input type="hidden" name="expectedActorId" value={actorId} />
      <input type="hidden" name="agreementId" value={agreementId} />
      {unavailable ? <p role="status" className="rounded-lg border p-3 text-sm">{unavailable}</p> : null}
      {!properties.loading && !properties.failed && !properties.query && properties.page?.total === 0
        && !properties.page.scopeUnavailable && !properties.page.invalidCursor ?
          <p className="text-sm text-muted-foreground">No properties are available for standalone signing in this workspace.</p> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <ScopedOptionPicker id="agreement-property" label="Property" placeholder="Choose a property"
          optionId={optionId} itemLabel={(item) => item.name} source={properties} value={selection.propertyId}
          onSelect={changeProperty} onBrowse={(query, afterId) => {
            const input = { query, afterId, selectedId: selection.propertyId || undefined };
            void properties.load(input, (signal) => read({ kind: "properties", ...input }, signal));
          }} />
        <ScopedOptionPicker key={selection.propertyId} id="agreement-unit" name="unitId" label="Rental" placeholder="Choose a rental"
          optionId={optionId} itemLabel={(item) => `${item.property} · ${item.code}`} source={units} value={unit?.id ?? ""}
          awaiting={property ? undefined : "Choose a property to see its rentals."} onSelect={changeUnit}
          onBrowse={property ? (query, afterId) => {
            const input = { query, afterId, selectedId: selection.unitId || undefined };
            void units.load(input, (signal) => read({ kind: "units", propertyId: property.id, ...input }, signal));
          } : undefined} />
      </div>
      <ScopedOptionPicker key={`${selection.propertyId}/${selection.unitId}`} id="agreement-version" name="versionId"
        label="Agreement PDF version" placeholder="Choose the exact version" optionId={optionId}
        itemLabel={(item) => `${item.title} · v${item.version} · ${item.filename}`} source={documents} value={version?.id ?? ""}
        awaiting={unit ? undefined : "Choose a rental to see its scanned PDFs."} description="The current PDF appears here after it passes scanning."
        onSelect={(versionId) => select({ ...selection, versionId })} onBrowse={unit ? (query, afterId) => {
          const input = { query, afterId, selectedId: selection.versionId || undefined };
          void documents.load(input, (signal) => read({ kind: "documents", propertyId: unit.propertyId, unitId: unit.id, ...input }, signal));
        } : undefined} />
      {unit && documents.page?.total === 0 && !documents.page.scopeUnavailable && !documents.page.invalidCursor && !documents.query ?
        <p className="text-sm text-muted-foreground">Upload a <Link className="font-medium underline" href={documentUploadHref("rental_agreement_source", { propertyId: unit.propertyId, returnTo: pathname })}>rental agreement PDF</Link> for this property or rental.</p>
        : null}
      {version ? <a className="w-fit text-sm font-medium underline" href={`/api/v1/documents/${version.documentId}/download?versionId=${version.id}`}>
        Download selected PDF
      </a> : null}
      <div className="grid gap-2">
        <Label htmlFor="agreement-emails">Renter email addresses</Label>
        <Textarea id="agreement-emails" name="emails" aria-describedby="agreement-emails-help" required
          maxLength={standaloneAgreementRosterMaxLength} rows={3} value={emails} onChange={(event) => setEmails(event.target.value)} />
        <p id="agreement-emails-help" className="text-sm text-muted-foreground">Enter up to eight renter email addresses, one per line. Anyone without a Crecy account gets an email invitation to create one at that address and sign.</p>
      </div>
      <AgreementIssueTerms authorityKey={authorityKey} />
      <Button className="w-fit" type="submit" disabled={loading || !version}>
        {issuance.pending ? "Saving signing request…" : "Create signing request"}
      </Button>
    </fieldset>
    <AgreementIssueFeedback {...issuance} />
  </form>;
}
