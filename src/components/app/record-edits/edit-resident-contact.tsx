"use client";

import { useId, useState } from "react";
import { CheckCircle2, LoaderCircle, Pencil, RotateCcw } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useRecordEdit } from "./use-record-edit";

type ResidentContact = {
  personId: string; firstName: string; lastName: string; email: string | null; phoneE164: string | null;
  version: number; portalAccess: "active" | "invited" | "none"; canEdit: boolean;
};

/**
 * Inline editor for a resident's name, email and phone.
 *
 * Opened from the resident directory, and from "Add an email to invite" when an invitation cannot be
 * sent because the resident has no email on file.
 */
export function EditResidentContact({ organizationId, personId, disabled = false, label = "Edit contact", emphasis = "outline" }: {
  organizationId: string; personId: string; disabled?: boolean; label?: string; emphasis?: "outline" | "ghost";
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState({ firstName: "", lastName: "", email: "", phone: "" });
  const edit = useRecordEdit<ResidentContact>(`/api/v1/residents/${personId}`, organizationId);
  const record = edit.record;
  const emailLocked = record?.portalAccess === "active";

  async function reload() {
    const loaded = await edit.load();
    if (loaded) setFields({ firstName: loaded.firstName, lastName: loaded.lastName, email: loaded.email ?? "", phone: loaded.phoneE164 ?? "" });
  }

  async function toggle() {
    if (open) { setOpen(false); return; }
    setOpen(true);
    await reload();
  }

  function update(field: keyof typeof fields, value: string) {
    setFields((current) => ({ ...current, [field]: value }));
    edit.changed();
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const saved = await edit.save(fields);
    if (saved) setFields({ firstName: saved.firstName ?? fields.firstName, lastName: saved.lastName ?? fields.lastName,
      email: saved.email ?? "", phone: saved.phoneE164 ?? "" });
  }

  return <div className={open ? "flex w-full flex-col items-end gap-2" : "flex flex-col items-end gap-2"}>
    <Button type="button" size="sm" variant={emphasis} disabled={disabled} aria-expanded={open} aria-controls={`${id}-form`} onClick={toggle}>
      <Pencil aria-hidden="true" className="h-4 w-4" />{label}
    </Button>
    {open ? <form id={`${id}-form`} onSubmit={submit} className="w-full max-w-md space-y-3 rounded-lg border bg-card p-4 text-left" noValidate>
      {edit.loading && !record ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" />Loading contact details…</p> : null}
      {record ? <>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1"><Label htmlFor={`${id}-first`}>First name</Label>
            <Input id={`${id}-first`} required maxLength={100} autoComplete="off" value={fields.firstName} disabled={!record.canEdit || edit.saving}
              onChange={(event) => update("firstName", event.target.value)} /></div>
          <div className="space-y-1"><Label htmlFor={`${id}-last`}>Last name</Label>
            <Input id={`${id}-last`} required maxLength={100} autoComplete="off" value={fields.lastName} disabled={!record.canEdit || edit.saving}
              onChange={(event) => update("lastName", event.target.value)} /></div>
        </div>
        <div className="space-y-1"><Label htmlFor={`${id}-email`}>Email</Label>
          <Input id={`${id}-email`} type="email" inputMode="email" maxLength={254} autoComplete="off" value={fields.email}
            disabled={!record.canEdit || edit.saving || emailLocked} aria-describedby={`${id}-email-hint`}
            onChange={(event) => update("email", event.target.value)} />
          <p id={`${id}-email-hint`} className="text-xs text-muted-foreground">
            {emailLocked ? "Locked: this resident signs in to the portal with this email."
              : record.portalAccess === "invited" ? "Changing the email cancels the pending invitation. Send a new one afterwards."
                : "Needed to invite this resident to the portal."}
          </p></div>
        <div className="space-y-1"><Label htmlFor={`${id}-phone`}>Phone</Label>
          <Input id={`${id}-phone`} type="tel" inputMode="tel" maxLength={32} autoComplete="off" placeholder="+1 202 555 0142" value={fields.phone}
            disabled={!record.canEdit || edit.saving} onChange={(event) => update("phone", event.target.value)} /></div>
        {!record.canEdit ? <p className="text-xs text-muted-foreground">You can view but not change this resident&apos;s contact details.</p> : null}
      </> : null}
      {edit.problem ? <Alert variant="destructive"><AlertDescription>{edit.problem.message}
        {edit.problem.conflict ? <Button type="button" size="sm" variant="outline" className="mt-2" onClick={reload}>
          <RotateCcw aria-hidden="true" className="h-4 w-4" />Reload details</Button> : null}
      </AlertDescription></Alert> : null}
      {edit.saved ? <p role="status" className="flex items-center gap-2 text-sm text-success"><CheckCircle2 aria-hidden="true" className="h-4 w-4" />Contact details saved.</p> : null}
      {record?.canEdit ? <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
        <Button type="submit" size="sm" disabled={edit.saving || disabled}>
          {edit.saving ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}Save contact
        </Button>
      </div> : null}
    </form> : null}
  </div>;
}
