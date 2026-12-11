export const assistedImplementationPath = "/settings/assisted-implementation";

export function possessionRecoveryHref(propertyId: string, importJobId?: string, after?: string) {
  const search = new URLSearchParams({ possessionProperty: propertyId });
  if (importJobId !== undefined) search.set("importJob", importJobId);
  if (after !== undefined) search.set("possessionAfter", after);
  return `${assistedImplementationPath}?${search}#scheduled-possession`;
}


export function possessionPropertiesHref(importJobId: string, after?: string) {
  const search = new URLSearchParams({ importJob: importJobId });
  if (after !== undefined) search.set("possessionPropertyAfter", after);
  return `${assistedImplementationPath}?${search}#scheduled-possession`;
}
