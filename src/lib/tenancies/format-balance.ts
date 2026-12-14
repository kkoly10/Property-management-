import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

export function formatBalance(amountMinor: string, currency: string, locale: AuthEntryLocale = "en-US") {
  const minor = BigInt(amountMinor);
  const magnitude = minor < 0 ? -minor : minor;
  const minorUnitsPerMajor = BigInt(100);
  return new Intl.NumberFormat(locale, { style: "currency", currency })
    .formatToParts(magnitude / minorUnitsPerMajor)
    .map((part) => part.type === "fraction" ? (magnitude % minorUnitsPerMajor).toString().padStart(2, "0") : part.value)
    .join("");
}
