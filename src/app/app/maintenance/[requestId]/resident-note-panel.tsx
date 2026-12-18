"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle, MessageSquareText } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";

/**
 * Add, correct or clear the note the resident reads about finished work. Separate from the staff-only
 * completion notes. Changing it after completion emails the resident; clearing it sends nothing.
 */
export function ResidentNotePanel({ workOrderId, organizationId, note, status, disabled }: {
  workOrderId: string; organizationId: string; note: string | null; status: string; disabled: boolean;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState(note ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const key = useRef<string | null>(null);
  const finished = status === "completed" || status === "closed";
  const unchanged = draft.trim() === (note ?? "");

  async function save() {
    setPending(true); setError(null); setSaved(false);
    key.current ??= crypto.randomUUID();
    try {
      const response = await fetch(`/api/v1/work-orders/${workOrderId}/resident-note`, {
        method: "POST", headers: { "content-type": "application/json", "idempotency-key": key.current },
        body: JSON.stringify({ organizationId, note: draft }),
      });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) { key.current = null; throw new Error(body.error ?? "The note could not be saved."); }
      key.current = null;
      setSaved(true);
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The note could not be saved.");
    } finally {
      setPending(false);
    }
  }

  return <WorkspacePanel
    title="Note for the resident"
    description={finished
      ? "The resident sees this on their request. Saving a change emails them."
      : "The resident sees this once the owner approves and the work is marked complete."}
    bodyClassName="space-y-3 p-5 sm:p-6"
  >
    {error ? <Alert variant="destructive"><AlertTitle>Not saved</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
    {saved ? <p role="status" className="flex items-center gap-1.5 text-sm text-success"><CheckCircle2 className="h-4 w-4" />Saved.</p> : null}
    <div className="space-y-2">
      <Label htmlFor={`resident-note-${workOrderId}`}>What the resident should know</Label>
      <Textarea id={`resident-note-${workOrderId}`} maxLength={1000} value={draft} disabled={disabled || pending}
        placeholder="We replaced the leaking valve. Let us know if you see any more water."
        onChange={(event) => { setDraft(event.target.value); setSaved(false); key.current = null; }} />
      <p className="text-xs text-muted-foreground">Leave out costs and internal details. Clear the box and save to remove the note.</p>
    </div>
    <Button type="button" variant="secondary" className="w-full" disabled={disabled || pending || unchanged} onClick={save}>
      {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <MessageSquareText className="h-4 w-4" />}
      {draft.trim() ? "Save note" : "Remove note"}
    </Button>
  </WorkspacePanel>;
}
