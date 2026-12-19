"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Trash2 } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { deviceVisitWindow } from "@/lib/operations/work-order-visits";

export type OnCallShiftView = {
  id: string; name: string; place: string; startsLabel: string; endsLabel: string; onCallNow: boolean; canCancel: boolean;
};

const ALL_PROPERTIES = "all";

export function ScheduleShiftForm({ organizationId, people, properties, canScheduleAllProperties }: {
  organizationId: string;
  people: Array<{ membershipId: string; name: string; roleLabel: string }>;
  properties: Array<{ id: string; name: string }>;
  canScheduleAllProperties: boolean;
}) {
  const router = useRouter();
  const [membershipId, setMembershipId] = useState(people[0]?.membershipId ?? "");
  const [place, setPlace] = useState(canScheduleAllProperties ? ALL_PROPERTIES : properties[0]?.id ?? "");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const key = useRef<string | null>(null);
  const changed = () => { key.current = null; setSaved(false); };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null); setSaved(false);
    const window = deviceVisitWindow(startsAt, endsAt);
    if (!membershipId) { setError("Choose who is on call."); return; }
    if (!window) { setError("Choose a start and an end, with the end after the start."); return; }
    setPending(true);
    key.current ??= crypto.randomUUID();
    try {
      const response = await fetch("/api/v1/on-call-shifts", {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": key.current },
        body: JSON.stringify({
          organizationId, membershipId, propertyId: place === ALL_PROPERTIES ? null : place,
          startsAt: window.scheduledStart, endsAt: window.scheduledEnd,
        }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) { key.current = null; throw new Error(body.error ?? "The shift could not be scheduled."); }
      key.current = null;
      setStartsAt(""); setEndsAt(""); setSaved(true);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The shift could not be scheduled.");
    } finally {
      setPending(false);
    }
  }

  return <WorkspacePanel
    title="Add a shift"
    description="Times are in this device's time zone. Shifts can overlap and last up to 14 days."
    bodyClassName="p-5 sm:p-6"
  >
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="on-call-person">Who is on call</Label>
          <NativeSelect id="on-call-person" value={membershipId} disabled={pending} onChange={(event) => { setMembershipId(event.target.value); changed(); }}>
            {people.map((person) => <option key={person.membershipId} value={person.membershipId}>{person.name} · {person.roleLabel}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="on-call-place">Covers</Label>
          <NativeSelect id="on-call-place" value={place} disabled={pending} onChange={(event) => { setPlace(event.target.value); changed(); }}>
            {canScheduleAllProperties ? <option value={ALL_PROPERTIES}>Every property</option> : null}
            {properties.map((property) => <option key={property.id} value={property.id}>{property.name}</option>)}
          </NativeSelect>
        </div>
        <div className="space-y-2">
          <Label htmlFor="on-call-start">Starts</Label>
          <Input id="on-call-start" type="datetime-local" required value={startsAt} disabled={pending} onChange={(event) => { setStartsAt(event.target.value); changed(); }} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="on-call-end">Ends</Label>
          <Input id="on-call-end" type="datetime-local" required value={endsAt} disabled={pending} onChange={(event) => { setEndsAt(event.target.value); changed(); }} />
        </div>
      </div>
      {error ? <Alert variant="destructive"><AlertTitle>Not scheduled</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending || people.length === 0}>
          {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
          Add shift
        </Button>
        {saved ? <span role="status" className="text-sm text-muted-foreground">Shift added.</span> : null}
      </div>
    </form>
  </WorkspacePanel>;
}

export function ShiftRow({ organizationId, shift }: { organizationId: string; shift: OnCallShiftView }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = useRef<string | null>(null);

  async function cancel() {
    setPending(true); setError(null);
    key.current ??= crypto.randomUUID();
    try {
      const response = await fetch(`/api/v1/on-call-shifts/${shift.id}`, {
        method: "DELETE", headers: { "content-type": "application/json", "idempotency-key": key.current },
        body: JSON.stringify({ organizationId }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      key.current = null;
      if (!response.ok) throw new Error(body.error ?? "The shift could not be removed.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The shift could not be removed.");
    } finally {
      setPending(false);
    }
  }

  return <li className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-6">
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-semibold">{shift.name}</p>
        {shift.onCallNow ? <Badge variant="success">On call now</Badge> : null}
      </div>
      <p className="text-sm text-muted-foreground">{shift.place}</p>
      <p className="text-sm text-muted-foreground tabular-nums">{shift.startsLabel} – {shift.endsLabel}</p>
      {error ? <p role="status" className="text-sm text-destructive">{error}</p> : null}
    </div>
    {shift.canCancel ? <Button type="button" variant="outline" size="sm" onClick={cancel} disabled={pending} className="self-start sm:self-center">
      {pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <Trash2 aria-hidden="true" className="h-4 w-4" />}
      {shift.onCallNow ? "End now" : "Remove"}
    </Button> : null}
  </li>;
}
