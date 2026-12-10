"use client";

import { ScopedOptionPicker, useScopedOptionPage, type ScopedOptionPickerProps } from "@/components/crecy/scoped-source-picker";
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
  const source = useScopedOptionPage(initial, existingLeaseOptionId);
  return { ...source, load: (organizationId: string, input: ExistingLeaseOptionsInput<K>) =>
    source.load(input, (signal) => requestLeaseSourcePage(organizationId, input, signal)) };
}

export function LeaseSourcePicker<T extends Parameters<typeof existingLeaseOptionId>[0]>(
  props: Omit<ScopedOptionPickerProps<T>, "optionId">,
) {
  return <ScopedOptionPicker {...props} optionId={existingLeaseOptionId} />;
}
