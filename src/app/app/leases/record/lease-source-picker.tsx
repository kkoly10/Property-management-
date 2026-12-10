"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import {
  existingLeaseOptionId, parseExistingLeaseOptionsPage, type ExistingLeaseOptionKind, type ExistingLeaseOptionsInput, type ExistingLeaseOptionsPage,
} from "@/lib/validation/existing-lease-options";

export async function requestLeaseSourcePage<K extends ExistingLeaseOptionKind>(
  organizationId: string, input: ExistingLeaseOptionsInput<K>, signal: AbortSignal, expectedActorId?: string,
) {
  const response = await fetch("/api/v1/tenancies/existing-lease-options", {
    method: "POST", headers: { "content-type": "application/json" }, signal,
    body: JSON.stringify({ ...input, organizationId, expectedActorId }),
  });
  if (!response.ok) return null;
  return parseExistingLeaseOptionsPage(input.kind, await response.json());
}

export function useLeaseSource<K extends ExistingLeaseOptionKind>(initial: ExistingLeaseOptionsPage<K> | null) {
  const request = useRef<AbortController | null>(null);
  const [page, setPage] = useState(initial);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  function replace(next: ExistingLeaseOptionsPage<K> | null) {
    request.current?.abort();
    setPage(next);
    setQuery("");
    setLoading(false);
    setFailed(false);
  }

  async function load(organizationId: string, input: ExistingLeaseOptionsInput<K>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      const next = await requestLeaseSourcePage(organizationId, input, controller.signal);
      if (controller.signal.aborted) return;
      if (!next) { setFailed(true); return; }
      setQuery(input.query ?? "");
      setPage((previous) => {
        if (!input.afterId || !previous || next.scopeUnavailable || next.invalidCursor) return next;
        const items = previous.items.filter((item) =>
          (next.selected || existingLeaseOptionId(item) !== input.selectedId) && !next.items.some((row) => existingLeaseOptionId(row) === existingLeaseOptionId(item)));
        return { ...next, items: [...items, ...next.items] };
      });
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const selected = page?.selected;
  const items = page?.scopeUnavailable ? [] : (page?.items ?? []);
  const options = selected && !page?.scopeUnavailable && !items.some((item) => existingLeaseOptionId(item) === existingLeaseOptionId(selected))
    ? [selected, ...items] : items;
  return { page, query, loading, failed, options, replace, load };
}

export function LeaseSourcePicker<K extends ExistingLeaseOptionKind>({
  id, label, placeholder, itemLabel, source, value, onSelect, onBrowse, awaiting, description,
}: {
  id: string;
  label: string;
  placeholder: string;
  itemLabel: (item: ExistingLeaseOptionsPage<K>["items"][number]) => string;
  source: ReturnType<typeof useLeaseSource<K>>;
  value: string;
  onSelect: (value: string) => void;
  onBrowse?: (query: string, afterId?: string) => void;
  awaiting?: string;
  description?: string;
}) {
  const [search, setSearch] = useState("");
  const { failed, loading, options, page, query } = source;
  const selected = options.some((option) => existingLeaseOptionId(option) === value) ? value : "";
  return (
    <div className="space-y-2" aria-busy={loading}>
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect id={id} required value={selected} disabled={loading || Boolean(awaiting) || failed}
        aria-describedby={`${id}-status`} onChange={(event) => onSelect(event.target.value)}>
        <option value="" disabled>{placeholder}</option>
        {options.map((option) => <option key={existingLeaseOptionId(option)} value={existingLeaseOptionId(option)}>{itemLabel(option)}</option>)}
      </NativeSelect>
      {onBrowse && !awaiting ? <>
        <div className="flex flex-wrap items-center gap-2">
          <Input className="min-w-36 flex-1" type="search" aria-label={`Search ${label.toLowerCase()}`} maxLength={80} value={search}
            disabled={loading} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => {
              if (event.key === "Enter") { event.preventDefault(); onBrowse(search.trim()); }
            }} />
          <Button type="button" variant="outline" size="sm" disabled={loading} aria-label={`Search ${label.toLowerCase()} options`}
            onClick={() => onBrowse(search.trim())}>
            {failed || page?.invalidCursor ? "Reload options" : "Search"}
          </Button>
          {page?.nextId && !failed ? <Button type="button" variant="outline" size="sm" disabled={loading} aria-label={`Load more ${label.toLowerCase()} options`}
            onClick={() => onBrowse(query, page.nextId ?? undefined)}>Load more</Button> : null}
        </div>
        <p id={`${id}-status`} className="text-xs text-muted-foreground" role="status">
          {loading ? "Loading options…" : failed || !page || page.scopeUnavailable ? "These options are unavailable. Search again to retry."
            : page.invalidCursor ? "This list changed. Reload its options."
            : page.total ? `${page.total.toLocaleString()} matching options.` : "No matching options."}
          {description ? ` ${description}` : null}
        </p>
      </> : <p id={`${id}-status`} className="text-xs text-muted-foreground">{awaiting ?? description}</p>}
    </div>
  );
}
