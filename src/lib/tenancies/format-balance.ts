export function formatBalance(amountMinor: string, currency: string) {
  const minor = BigInt(amountMinor);
  const magnitude = minor < 0 ? -minor : minor;
  const minorUnitsPerMajor = BigInt(100);
  return new Intl.NumberFormat("en-US", { style: "currency", currency })
    .formatToParts(magnitude / minorUnitsPerMajor)
    .map((part) => part.type === "fraction" ? (magnitude % minorUnitsPerMajor).toString().padStart(2, "0") : part.value)
    .join("");
}
