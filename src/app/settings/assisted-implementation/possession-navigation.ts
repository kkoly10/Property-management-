import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

export const assistedImplementationPath = "/settings/assisted-implementation";

export function canceledImportStageReceiptHref(importJobId: string, locale: AuthEntryLocale) {
  const search = new URLSearchParams({ stageReceipt: importJobId });
  if (locale === "es-MX") search.set("lang", locale);
  return `${assistedImplementationPath}?${search}`;
}

export function possessionRecoveryHref(propertyId: string, importJobId?: string, after?: string) {
  const search = new URLSearchParams({ possessionProperty: propertyId });
  if (importJobId !== undefined) search.set("importJob", importJobId);
  if (after !== undefined) search.set("possessionAfter", after);
  return `${assistedImplementationPath}?${search}#scheduled-possession`;
}

export function possessionReceiptHref(propertyId: string, importJobId: string) {
  return `${assistedImplementationPath}?${new URLSearchParams({ possessionReceipt: propertyId, importJob: importJobId })}`;
}


export function possessionPropertiesHref(importJobId: string, after?: string) {
  const search = new URLSearchParams({ importJob: importJobId });
  if (after !== undefined) search.set("possessionPropertyAfter", after);
  return `${assistedImplementationPath}?${search}#scheduled-possession`;
}
