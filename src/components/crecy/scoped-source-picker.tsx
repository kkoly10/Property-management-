"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import type { ScopedOptionInput, ScopedOptionPage } from "@/lib/validation/scoped-options";

export function useScopedOptionPage<T>(initial: ScopedOptionPage<T> | null, optionId: (item: T) => string, initialQuery = "") {
  const request = useRef<AbortController | null>(null);
  const [page, setPage] = useState(initial);
  const [query, setQuery] = useState(initialQuery);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => () => request.current?.abort(), []);

  function replace(next: ScopedOptionPage<T> | null, nextQuery = "") {
    request.current?.abort();
    setPage(next);
    setQuery(nextQuery);
    setLoading(false);
    setFailed(false);
  }

  async function load(input: Pick<ScopedOptionInput, "query" | "afterId" | "selectedId">,
    read: (signal: AbortSignal) => Promise<ScopedOptionPage<T> | null>) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      const next = await read(controller.signal);
      if (controller.signal.aborted) return;
      if (!next) { setFailed(true); return; }
      setQuery(input.query ?? "");
      setPage((previous) => {
        if (!input.afterId || !previous || next.scopeUnavailable || next.invalidCursor) return next;
        const incoming = new Set(next.items.map(optionId));
        const retained = previous.items.filter((item) => {
          const id = optionId(item);
          return !incoming.has(id) && (Boolean(next.selected) || id !== input.selectedId);
        });
        return { ...next, items: [...retained, ...next.items] };
      });
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }

  const selected = page?.selected;
  const items = page?.scopeUnavailable ? [] : (page?.items ?? []);
  const options = selected && !page?.scopeUnavailable && !items.some((item) => optionId(item) === optionId(selected))
    ? [selected, ...items] : items;
  return { page, query, loading, failed, options, replace, load };
}

export type ScopedOptionPickerProps<T> = {
  id: string;
  name?: string;
  label: string;
  placeholder: string;
  itemLabel: (item: T) => string;
  optionId: (item: T) => string;
  source: Pick<ReturnType<typeof useScopedOptionPage<T>>, "page" | "query" | "loading" | "failed" | "options">;
  value: string;
  onSelect: (value: string) => void;
  onBrowse?: (query: string, afterId?: string) => void;
  disabled?: boolean;
  awaiting?: string;
  description?: string;
  emptyMessage?: string;
};

export function ScopedOptionPicker<T>({
  id, name, label, placeholder, itemLabel, optionId, source, value, onSelect, onBrowse, disabled, awaiting, description, emptyMessage,
}: ScopedOptionPickerProps<T>) {
  const { failed, loading, options, page, query } = source;
  const [search, setSearch] = useState(query);
  const selected = options.some((option) => optionId(option) === value) ? value : "";
  return (
    <div className="space-y-2" aria-busy={loading}>
      <Label htmlFor={id}>{label}</Label>
      <NativeSelect id={id} name={name} required value={selected} disabled={disabled || loading || Boolean(awaiting) || failed}
        aria-describedby={`${id}-status`} onChange={(event) => onSelect(event.target.value)}>
        <option value="" disabled>{placeholder}</option>
        {options.map((option) => <option key={optionId(option)} value={optionId(option)}>{itemLabel(option)}</option>)}
      </NativeSelect>
      {onBrowse && !awaiting ? <>
        <div className="flex flex-wrap items-center gap-2">
          <Input className="min-w-36 flex-1" type="search" aria-label={`Search ${label.toLowerCase()}`} maxLength={80} value={search}
            disabled={disabled || loading} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => {
              if (event.key === "Enter") { event.preventDefault(); onBrowse(search.trim()); }
            }} />
          <Button type="button" variant="outline" size="sm" disabled={disabled || loading} aria-label={`Search ${label.toLowerCase()} options`}
            onClick={() => onBrowse(search.trim())}>
            {failed || page?.invalidCursor ? "Reload options" : "Search"}
          </Button>
          {page?.nextId && !failed ? <Button type="button" variant="outline" size="sm" disabled={disabled || loading} aria-label={`Load more ${label.toLowerCase()} options`}
            onClick={() => onBrowse(query, page.nextId ?? undefined)}>Load more</Button> : null}
        </div>
        <p id={`${id}-status`} className="text-xs text-muted-foreground" role="status">
          {loading ? "Loading options…" : failed || !page || page.scopeUnavailable ? "These options are unavailable. Search again to retry."
            : page.invalidCursor ? "This list changed. Reload its options."
            : page.total ? `${page.total.toLocaleString()} matching options.` : emptyMessage ?? "No matching options."}
          {description ? ` ${description}` : null}
        </p>
      </> : <p id={`${id}-status`} className="text-xs text-muted-foreground">{awaiting ?? description}</p>}
    </div>
  );
}
