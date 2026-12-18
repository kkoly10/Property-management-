"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle, Play, RotateCcw } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { autoMapImportColumns } from "@/lib/imports/csv";
import { classifyImportMoneyHeader, importMoneyFields, importMoneyHeaderHint, type ImportMoneyField } from "@/lib/imports/money";
import { IMPORT_COPY, importError, SPANISH_IMPORT_FIELDS } from "../import-copy";

const portfolioFields = [
  { key: "propertyName", label: "Property name", required: true },
  { key: "propertyType", label: "Property type", required: true },
  { key: "addressLine1", label: "Address line 1", required: true },
  { key: "addressLine2", label: "Address line 2", required: false },
  { key: "locality", label: "City / locality", required: false },
  { key: "subdivisionCode", label: "State / province", required: false },
  { key: "postalCode", label: "Postal code", required: false },
  { key: "countryCode", label: "Country code", required: true },
  { key: "timeZone", label: "Time zone", required: true },
  { key: "unitCode", label: "Unit code", required: false },
  { key: "unitType", label: "Unit type", required: false },
  { key: "bedrooms", label: "Bedrooms", required: false },
  { key: "bathrooms", label: "Bathrooms", required: false },
  { key: "squareFeet", label: "Square feet", required: false },
] as const;

// Occupied-lease import: identify an already-imported unit, then the primary resident + lease terms +
// an optional opening receivable. The command activates the tenancy and posts the opening balance.
const occupiedFields = [
  { key: "propertyName", label: "Property name", required: true },
  { key: "addressLine1", label: "Address line 1", required: true },
  { key: "locality", label: "City / locality", required: false },
  { key: "countryCode", label: "Country code", required: true },
  { key: "unitCode", label: "Unit code", required: true },
  { key: "householdName", label: "Household name", required: false },
  { key: "primaryFirstName", label: "Primary resident first name", required: true },
  { key: "primaryLastName", label: "Primary resident last name", required: true },
  { key: "primaryEmail", label: "Primary resident email", required: false },
  { key: "primaryPhone", label: "Primary resident phone (E.164)", required: false },
  { key: "leaseStartDate", label: "Lease start date", required: true },
  { key: "leaseEndDate", label: "Lease end date", required: false },
  { key: "rentAmountMinor", label: "Rent amount ($)", required: true },
  { key: "rentFrequency", label: "Rent frequency", required: true },
  { key: "currencyCode", label: "Currency code", required: true },
  { key: "externalReference", label: "External reference", required: false },
  { key: "openingBalanceMinor", label: "Opening balance ($)", required: false },
  { key: "firstChargeDueDate", label: "First charge due date", required: false },
] as const;

// Combined import: one row is a property + unit + occupied lease, so it needs the portfolio identity
// fields AND the resident/lease fields together.
const combinedFields = [
  { key: "propertyName", label: "Property name", required: true },
  { key: "propertyType", label: "Property type", required: true },
  { key: "addressLine1", label: "Address line 1", required: true },
  { key: "addressLine2", label: "Address line 2", required: false },
  { key: "locality", label: "City / locality", required: false },
  { key: "subdivisionCode", label: "State / province", required: false },
  { key: "postalCode", label: "Postal code", required: false },
  { key: "countryCode", label: "Country code", required: true },
  { key: "timeZone", label: "Time zone", required: true },
  { key: "unitCode", label: "Unit code", required: true },
  { key: "unitType", label: "Unit type", required: false },
  { key: "bedrooms", label: "Bedrooms", required: false },
  { key: "bathrooms", label: "Bathrooms", required: false },
  { key: "squareFeet", label: "Square feet", required: false },
  { key: "householdName", label: "Household name", required: false },
  { key: "primaryFirstName", label: "Primary resident first name", required: true },
  { key: "primaryLastName", label: "Primary resident last name", required: true },
  { key: "primaryEmail", label: "Primary resident email", required: false },
  { key: "primaryPhone", label: "Primary resident phone (E.164)", required: false },
  { key: "leaseStartDate", label: "Lease start date", required: true },
  { key: "leaseEndDate", label: "Lease end date", required: false },
  { key: "rentAmountMinor", label: "Rent amount ($)", required: true },
  { key: "rentFrequency", label: "Rent frequency", required: true },
  { key: "currencyCode", label: "Currency code", required: true },
  { key: "externalReference", label: "External reference", required: false },
  { key: "openingBalanceMinor", label: "Opening balance ($)", required: false },
  { key: "firstChargeDueDate", label: "First charge due date", required: false },
] as const;

// Residents import: locate an existing tenancy by property + unit, then describe the co-resident.
const residentFields = [
  { key: "propertyName", label: "Property name", required: true },
  { key: "addressLine1", label: "Address line 1", required: true },
  { key: "locality", label: "City / locality", required: false },
  { key: "countryCode", label: "Country code", required: true },
  { key: "unitCode", label: "Unit code", required: true },
  { key: "firstName", label: "Resident first name", required: true },
  { key: "lastName", label: "Resident last name", required: true },
  { key: "email", label: "Resident email", required: false },
  { key: "phone", label: "Resident phone (E.164)", required: false },
  { key: "financiallyResponsible", label: "Financially responsible (true/false)", required: false },
  { key: "startsOn", label: "Member since", required: false },
] as const;

// Opening-balance import: locate an existing tenancy, then post one balanced receivable.
const openingBalanceFields = [
  { key: "propertyName", label: "Property name", required: true },
  { key: "addressLine1", label: "Address line 1", required: true },
  { key: "locality", label: "City / locality", required: false },
  { key: "countryCode", label: "Country code", required: true },
  { key: "unitCode", label: "Unit code", required: true },
  { key: "openingBalanceMinor", label: "Opening balance ($)", required: true },
  { key: "effectiveDate", label: "Effective date", required: false },
  { key: "memo", label: "Memo", required: false },
] as const;

/**
 * Mapping controls for the job's OWN leg.
 *
 * Every leg's validate command rejects a mapping that omits its required keys, so rendering the wrong
 * field set does not merely look odd — it makes the leg unusable, because the operator has no control
 * for the columns the command demands.
 */
const FIELDS_BY_IMPORT_TYPE: Record<string, readonly { key: string; label: string; required: boolean }[]> = {
  portfolio: portfolioFields,
  leases: occupiedFields,
  combined: combinedFields,
  residents: residentFields,
  opening_balances: openingBalanceFields,
};

function isMoneyField(key: string): key is ImportMoneyField {
  return (importMoneyFields as readonly string[]).includes(key);
}

function mappedColumns(mapping: Record<string, string>) {
  return Object.fromEntries(Object.entries(mapping).map(([key, column]) => [key, column.trim()] as const)
    .filter(([, column]) => column.length > 0));
}

export function ImportWorkflow({ jobId, importType, headers, currentMapping, currentOptions, status, validationHash, disabled, locale = "en-US" }: {
  jobId: string; importType: string; headers: string[]; currentMapping: Record<string, string>;
  currentOptions?: { dedupeMode: "strict" | "review"; dateLocale: string };
  status: string; validationHash: string | null; disabled: boolean; locale?: AuthEntryLocale;
}) {
  const copy = IMPORT_COPY[locale];
  const spanish = locale === "es-MX";
  const fields: readonly { key: string; label: string; required: boolean }[] =
    (Object.hasOwn(FIELDS_BY_IMPORT_TYPE, importType) ? FIELDS_BY_IMPORT_TYPE[importType] : undefined) ?? portfolioFields;
  const router = useRouter();
  const savedDedupeMode = currentOptions?.dedupeMode ?? "strict";
  const [mapping, setMapping] = useState<Record<string, string>>(() => Object.keys(currentMapping).length ? currentMapping : autoMapImportColumns(headers));
  const [dedupeMode, setDedupeMode] = useState(savedDedupeMode);
  const [pending, setPending] = useState<"validate" | "commit" | null>(null);
  const [message, setMessage] = useState<{ tone: "error" | "success"; text: string } | null>(null);
  const locked = disabled || status === "completed" || status === "canceled" || pending !== null;
  const selectedColumns = mappedColumns(mapping);
  const savedColumns = mappedColumns(currentMapping);
  const ready = status === "ready" && Boolean(validationHash);
  const needsValidation = ready && (dedupeMode !== savedDedupeMode
    || fields.some(({ key }) => selectedColumns[key] !== savedColumns[key]));
  const canCommit = !locked && ready && !needsValidation;

  async function validate() {
    setPending("validate"); setMessage(null);
    try {
      const response = await fetch(`/api/v1/imports/${jobId}/validate`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ mapping: selectedColumns, options: { dedupeMode, dateLocale: currentOptions?.dateLocale ?? "en-US" } }),
      });
      const body = await response.json() as { status?: string; totals?: { errors: number }; error?: string };
      if (!response.ok) throw new Error(body.error ?? copy.validateError);
      setMessage({ tone: body.status === "ready" ? "success" : "error", text: body.status === "ready" ? copy.validRows : copy.invalidRows(body.totals?.errors ?? 0) });
      router.refresh();
    } catch (caught) {
      setMessage({ tone: "error", text: importError(locale, caught, copy.validateError) });
    } finally {
      setPending(null);
    }
  }

  async function commit() {
    if (!canCommit || !validationHash) return;
    setPending("commit"); setMessage(null);
    try {
      const response = await fetch(`/api/v1/imports/${jobId}/commit`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedValidationHash: validationHash }),
      });
      const body = await response.json() as { status?: string; error?: string };
      if (!response.ok) throw new Error(body.error ?? copy.commitError);
      setMessage({ tone: "success", text: copy.committedBatch });
      router.refresh();
    } catch (caught) {
      setMessage({ tone: "error", text: importError(locale, caught, copy.commitError) });
    } finally {
      setPending(null);
    }
  }

  const requiredFields = fields.filter((field) => field.required);
  const optionalFields = fields.filter((field) => !field.required);
  const mappingControl = (field: { key: string; label: string; required: boolean }) => {
    // Amounts were converted from dollars only in the money columns recognized at upload, so a money
    // field offers just those columns (the validate route enforces the same rule).
    const money = isMoneyField(field.key) ? field.key : null;
    const options = money ? headers.filter((header) => classifyImportMoneyHeader(header)?.field === money) : headers;
    const cents = money !== null && classifyImportMoneyHeader(mapping[field.key] ?? "")?.unit === "minor";
    const hintId = `mapping-${field.key}-hint`;
    return (
      <div key={field.key} className="space-y-2">
        <Label htmlFor={`mapping-${field.key}`}>{spanish ? SPANISH_IMPORT_FIELDS[field.key] ?? field.label : field.label}{field.required ? " *" : ""}</Label>
        <NativeSelect
          id={`mapping-${field.key}`}
          value={mapping[field.key] ?? ""}
          disabled={locked}
          aria-describedby={money ? hintId : undefined}
          onChange={(event) => setMapping((current) => ({ ...current, [field.key]: event.target.value }))}
        >
          <option value="">{copy.notMapped}</option>
          {options.map((header) => <option key={header} value={header}>{header}</option>)}
        </NativeSelect>
        {money ? <p id={hintId} className="text-xs leading-5 text-muted-foreground">
          {cents ? copy.moneyCentsHint : money === "rentAmountMinor" ? copy.rentHint : copy.openingBalanceHint}
          {options.length ? "" : ` ${copy.moneyColumnMissing(importMoneyHeaderHint(money))}`}
        </p> : null}
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <section className="space-y-3" aria-labelledby="required-mappings-heading">
        <div>
          <p id="required-mappings-heading" className="text-sm font-semibold">{copy.required}</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{copy.requiredHelp}</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">{requiredFields.map(mappingControl)}</div>
      </section>

      {optionalFields.length ? (
        <details data-testid="optional-import-mappings" className="overflow-hidden rounded-xl border bg-card">
          <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold marker:hidden">
            <span>{copy.optional}</span>
            <span className="text-xs font-medium text-muted-foreground">{copy.fieldCount(optionalFields.length)}</span>
          </summary>
          <div className="grid gap-4 border-t px-4 py-4 sm:grid-cols-2">
            {optionalFields.map(mappingControl)}
          </div>
        </details>
      ) : null}

      <div className="space-y-2">
        <Label htmlFor="dedupe-mode">{copy.dedupe}</Label>
        <NativeSelect id="dedupe-mode" value={dedupeMode} disabled={locked} onChange={(event) => setDedupeMode(event.target.value as "strict" | "review")}>
          <option value="strict">{copy.strict}</option><option value="review">{copy.review}</option>
        </NativeSelect>
      </div>
      {validationHash ? <div className="rounded-lg border bg-muted/50 p-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{copy.validationHash}</p>
        <p className="mt-1 break-all font-mono text-xs">{validationHash}</p>
      </div> : null}
      {needsValidation ? <p role="status" className="text-sm font-medium">{copy.pendingMappingChanges}</p> : null}
      {message && (!needsValidation || message.tone === "error") ? <Alert variant={message.tone === "error" ? "destructive" : "info"}>
        {message.tone === "success" ? <CheckCircle2 aria-hidden="true" className="h-5 w-5" /> : <RotateCcw aria-hidden="true" className="h-5 w-5" />}
        <AlertTitle>{message.tone === "success" ? copy.updated : copy.attention}</AlertTitle><AlertDescription>{message.text}</AlertDescription>
      </Alert> : null}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" variant="outline" className="w-full sm:flex-1" disabled={locked} onClick={validate}>
          {pending === "validate" ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <RotateCcw aria-hidden="true" className="h-4 w-4" />}
          {pending === "validate" ? copy.validating : status === "ready" || status === "failed" ? copy.validateAgain : copy.validate}
        </Button>
        <Button type="button" className="w-full sm:flex-1" disabled={!canCommit} onClick={commit}>
          {pending === "commit" ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Play aria-hidden="true" className="h-4 w-4" />}
          {pending === "commit" ? copy.committing : copy.commit}
        </Button>
      </div>
    </div>
  );
}
