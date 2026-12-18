"use client";

import { useCallback, useRef, useState } from "react";
import { useRouter } from "next/navigation";

export type RecordEditProblem = { message: string; conflict: boolean };

/**
 * Load-then-save state for one record edit form.
 *
 * The idempotency key is minted lazily on the first save attempt and kept across a network failure,
 * so a retry cannot apply the edit twice; any HTTP refusal, any edit to the form and every success
 * clears it (the next save is a different request against a newer version).
 */
export function useRecordEdit<EditedRecord extends { version: number }>(endpoint: string, organizationId: string) {
  const router = useRouter();
  const [record, setRecord] = useState<EditedRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<RecordEditProblem | null>(null);
  const [saved, setSaved] = useState(false);
  const operation = useRef<{ key: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setProblem(null); setSaved(false); operation.current = null;
    try {
      const response = await fetch(`${endpoint}?${new URLSearchParams({ organizationId })}`, { cache: "no-store" });
      const body = await response.json().catch(() => ({})) as EditedRecord & { error?: string };
      if (!response.ok) throw new Error(body.error ?? "The current details could not be loaded.");
      setRecord(body);
      return body as EditedRecord;
    } catch (caught) {
      setProblem({ message: caught instanceof Error ? caught.message : "The current details could not be loaded.", conflict: false });
      return null;
    } finally {
      setLoading(false);
    }
  }, [endpoint, organizationId]);

  function changed() {
    operation.current = null; setSaved(false); setProblem(null);
  }

  async function save(fields: object) {
    if (!record || saving) return null;
    setSaving(true); setProblem(null); setSaved(false);
    operation.current ??= { key: crypto.randomUUID() };
    try {
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { "content-type": "application/json", "idempotency-key": operation.current.key },
        body: JSON.stringify({ ...fields, organizationId, expectedVersion: record.version }),
      });
      const body = await response.json().catch(() => ({})) as Partial<EditedRecord> & { error?: string; code?: string };
      if (!response.ok) {
        operation.current = null;
        setProblem({ message: body.error ?? "The changes could not be saved.", conflict: body.code === "VERSION_CONFLICT" });
        return null;
      }
      operation.current = null;
      setRecord((current) => current ? { ...current, ...body } : current);
      setSaved(true);
      router.refresh();
      return body;
    } catch {
      // No answer arrived: keep the key so a retry replays rather than repeats the save.
      setProblem({ message: "The connection dropped before the save was confirmed. Save again to retry safely.", conflict: false });
      return null;
    } finally {
      setSaving(false);
    }
  }

  return { record, loading, saving, problem, saved, load, save, changed };
}
