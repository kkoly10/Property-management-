"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { retryDocumentScanAction } from "./scan-retry-action";

export function DocumentScanRetryForm({ organizationId, documentVersionId, jobId }: {
  organizationId: string;
  documentVersionId: string;
  jobId: string;
}) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [attempt, setAttempt] = useState<{ operationId: string; reason: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reasonId = `document-scan-retry-${documentVersionId}`;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || queued) return;
    const message = reason.trim();
    if (message.length < 8) {
      setError("Enter a reason between 8 and 500 characters.");
      return;
    }
    const submission = attempt ?? { operationId: crypto.randomUUID(), reason: message };
    setAttempt(submission);
    setPending(true);
    setError(null);
    try {
      const result = await retryDocumentScanAction({ organizationId, documentVersionId, jobId, ...submission });
      if (result.status === "queued") {
        setQueued(true);
        router.refresh();
      } else {
        if (result.status === "error") setAttempt(null);
        setError(result.message);
      }
    } catch {
      setError("The retry could not be confirmed. Submit the same request again.");
    } finally {
      setPending(false);
    }
  }

  if (queued) return <p role="status" className="max-w-64 text-sm">Scan queued. The file stays quarantined until a scan passes.</p>;

  return (
    <form className="w-full space-y-2 sm:w-64" onSubmit={submit}>
      <Label htmlFor={reasonId}>Reason for retry</Label>
      <Textarea id={reasonId} value={reason} readOnly={Boolean(attempt)} minLength={8} maxLength={500} required
        onChange={(event) => setReason(event.target.value)} />
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit" variant="outline" size="sm" disabled={pending}>
        {pending ? "Queuing scan…" : attempt ? "Confirm retry" : "Retry scan"}
      </Button>
    </form>
  );
}
