"use client";

import { useId, useState } from "react";
import { CheckCircle2, LoaderCircle, Pencil, RotateCcw } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useRecordEdit, type RecordEditProblem } from "./use-record-edit";

type PropertyDetails = {
  propertyId: string; name: string; addressLine1: string; addressLine2: string; locality: string; subdivisionCode: string;
  postalCode: string; countryCode: string; version: number; archived: boolean;
};
type UnitLabel = { unitId: string; unitCode: string; version: number; archived: boolean };
type PropertyFields = Pick<PropertyDetails, "name" | "addressLine1" | "addressLine2" | "locality" | "subdivisionCode" | "postalCode">;

function Problem({ problem, onReload }: { problem: RecordEditProblem | null; onReload: () => void }) {
  if (!problem) return null;
  return <Alert variant="destructive"><AlertDescription>{problem.message}
    {problem.conflict ? <Button type="button" size="sm" variant="outline" className="mt-2" onClick={onReload}>
      <RotateCcw aria-hidden="true" className="h-4 w-4" />Reload</Button> : null}
  </AlertDescription></Alert>;
}

function EditPropertyDetails({ organizationId, propertyId }: { organizationId: string; propertyId: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState<PropertyFields>({ name: "", addressLine1: "", addressLine2: "", locality: "", subdivisionCode: "", postalCode: "" });
  const edit = useRecordEdit<PropertyDetails>(`/api/v1/properties/${propertyId}`, organizationId);

  async function reload() {
    const loaded = await edit.load();
    if (loaded) setFields({ name: loaded.name, addressLine1: loaded.addressLine1, addressLine2: loaded.addressLine2,
      locality: loaded.locality, subdivisionCode: loaded.subdivisionCode, postalCode: loaded.postalCode });
  }
  const update = (field: keyof PropertyFields, value: string) => { setFields((current) => ({ ...current, [field]: value })); edit.changed(); };
  const input = (field: keyof PropertyFields, label: string, max: number, extra: React.ComponentProps<typeof Input> = {}) =>
    <div className="space-y-1"><Label htmlFor={`${id}-${field}`}>{label}</Label>
      <Input id={`${id}-${field}`} maxLength={max} value={fields[field]} disabled={edit.saving || edit.record?.archived}
        onChange={(event) => update(field, event.target.value)} {...extra} /></div>;

  return <section className="space-y-2">
    <Button type="button" size="sm" variant="outline" className="w-full" aria-expanded={open} aria-controls={`${id}-form`}
      onClick={async () => { if (open) setOpen(false); else { setOpen(true); await reload(); } }}>
      <Pencil aria-hidden="true" className="h-4 w-4" />Edit property name and address
    </Button>
    {open ? <form id={`${id}-form`} className="space-y-3 rounded-lg border p-4" noValidate
      onSubmit={async (event) => { event.preventDefault(); await edit.save(fields); }}>
      {edit.loading && !edit.record ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />Loading property details…</p> : null}
      {edit.record ? <>
        {input("name", "Property name", 160, { required: true })}
        {input("addressLine1", "Street address", 200, { required: true, autoComplete: "address-line1" })}
        {input("addressLine2", "Address line 2", 200, { autoComplete: "address-line2" })}
        <div className="grid gap-3 sm:grid-cols-3">
          {input("locality", "City", 120, { autoComplete: "address-level2" })}
          {input("subdivisionCode", "State / province", 20, { autoComplete: "address-level1" })}
          {input("postalCode", "Postal code", 20, { autoComplete: "postal-code" })}
        </div>
        <p className="text-xs text-muted-foreground">Country ({edit.record.countryCode}) and time zone stay as set when the property was created.</p>
        {edit.record.archived ? <p className="text-xs text-muted-foreground">Archived properties cannot be edited.</p> : null}
      </> : null}
      <Problem problem={edit.problem} onReload={reload} />
      {edit.saved ? <p role="status" className="flex items-center gap-2 text-sm text-success"><CheckCircle2 aria-hidden="true" className="h-4 w-4" />Property details saved.</p> : null}
      {edit.record && !edit.record.archived ? <Button type="submit" size="sm" className="w-full" disabled={edit.saving}>
        {edit.saving ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}Save property details
      </Button> : null}
    </form> : null}
  </section>;
}

function EditUnitLabel({ organizationId, units }: { organizationId: string; units: ReadonlyArray<{ id: string; unitCode: string }> }) {
  const id = useId();
  const [unitId, setUnitId] = useState("");
  const [unitCode, setUnitCode] = useState("");
  const edit = useRecordEdit<UnitLabel>(`/api/v1/units/${unitId || "none"}`, organizationId);
  const { load } = edit;

  async function reload() {
    const loaded = await load();
    if (loaded) setUnitCode(loaded.unitCode);
  }

  if (!units.length) return null;
  return <section className="space-y-3 rounded-lg border p-4">
    <div className="space-y-1"><Label htmlFor={`${id}-unit`}>Rename a unit</Label>
      <NativeSelect id={`${id}-unit`} value={unitId} onChange={(event) => { setUnitId(event.target.value); setUnitCode(""); edit.changed(); }}>
        <option value="">Choose a unit</option>
        {units.map((unit) => <option key={unit.id} value={unit.id}>{unit.unitCode}</option>)}
      </NativeSelect></div>
    {unitId ? <form className="space-y-3" noValidate onSubmit={async (event) => { event.preventDefault(); await edit.save({ unitCode }); }}>
      {edit.record?.unitId !== unitId ? <Button type="button" size="sm" variant="outline" disabled={edit.loading} onClick={reload}>
        {edit.loading ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Pencil aria-hidden="true" className="h-4 w-4" />}Edit this unit&apos;s label
      </Button> : <>
        <div className="space-y-1"><Label htmlFor={`${id}-code`}>Unit label</Label>
          <Input id={`${id}-code`} required maxLength={80} value={unitCode} disabled={edit.saving || edit.record.archived}
            onChange={(event) => { setUnitCode(event.target.value); edit.changed(); }} /></div>
        <Button type="submit" size="sm" className="w-full" disabled={edit.saving || edit.record.archived}>
          {edit.saving ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}Save unit label
        </Button>
      </>}
      <Problem problem={edit.problem} onReload={reload} />
      {edit.saved ? <p role="status" className="flex items-center gap-2 text-sm text-success"><CheckCircle2 aria-hidden="true" className="h-4 w-4" />Unit label saved.</p> : null}
    </form> : null}
  </section>;
}

/** Property name/address and unit label editors for the property workspace. */
export function PropertyRecordEdits({ organizationId, propertyId, units }: {
  organizationId: string; propertyId: string; units: ReadonlyArray<{ id: string; unitCode: string }>;
}) {
  return <div className="mt-4 space-y-3">
    <EditPropertyDetails organizationId={organizationId} propertyId={propertyId} />
    <EditUnitLabel organizationId={organizationId} units={units} />
  </div>;
}
