/**
 * How a home is named to people: "Maple Court · Unit 101" for a building, "Birch Hollow house ·
 * Basement apartment" for a rental inside a house, and just "Maple Avenue house" when the rental is the
 * whole house. A unit code (101, 3B, PH-2) reads as "Unit 101"; a descriptive name stands alone, because
 * "Unit Basement apartment" is not how anyone talks about a basement.
 */
export type HomeLabelLanguage = "en" | "es" | "fr";

const unitWord: Record<HomeLabelLanguage, string> = { en: "Unit", es: "Unidad", fr: "Logement" };

function languageOf(locale: string | undefined): HomeLabelLanguage {
  const tag = (locale ?? "en").toLowerCase();
  return tag.startsWith("es") ? "es" : tag.startsWith("fr") ? "fr" : "en";
}

const normalize = (value: string) => value.trim().replace(/\s+/g, " ").toLowerCase();

/** True for short codes such as 101, 3B, A, PH1 or B-12, and false for names such as "Basement apartment". */
export function isUnitCode(value: string) {
  const code = value.trim();
  if (!code) return false;
  // Already says what it is ("Apt 4", "Suite 200", "#3"): never prefix a second word.
  if (/^(unit|apt\.?|apartment|suite|ste\.?|#|unidad|depto\.?|departamento|logement)\b/i.test(code) || code.startsWith("#")) return false;
  if (/^[A-Za-z]{1,3}$/.test(code)) return true;
  return /\d/.test(code) && code.length <= 12 && !/\s\S+\s/.test(code);
}

/** "Unit 101", or the rental's own name when it is not a code. Empty input gives an empty string. */
export function unitLabel(unit: string | null | undefined, locale?: string, options: { midSentence?: boolean } = {}) {
  const value = unit?.trim() ?? "";
  if (!value) return "";
  const word = unitWord[languageOf(locale)];
  return isUnitCode(value) ? `${options.midSentence ? word.toLowerCase() : word} ${value}` : value;
}

/**
 * The property and the unit together. The unit is left out when it repeats the property's name (a whole
 * house rented as one rental is usually set up with the same name twice).
 */
export function homeLabel(property: string | null | undefined, unit: string | null | undefined, locale?: string, separator = " · ",
  options: { midSentence?: boolean } = {}) {
  const place = property?.trim() ?? "";
  const space = unit?.trim() ?? "";
  if (!space || (place && normalize(place) === normalize(space))) return place;
  const label = unitLabel(space, locale, options);
  return place ? `${place}${separator}${label}` : label;
}

/** The unit part alone, for a line whose heading already names the property; empty when it would repeat it. */
export function unitPart(property: string | null | undefined, unit: string | null | undefined, locale?: string) {
  const place = property?.trim() ?? "";
  const space = unit?.trim() ?? "";
  return !space || (place && normalize(place) === normalize(space)) ? "" : unitLabel(space, locale);
}
