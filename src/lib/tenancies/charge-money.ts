// Money and date helpers shared by the tenancy page (server) and its forms (client).

/** Dollars typed by a person, as integer minor units; null when it is not a usable amount. */
export function toMinor(value: string) {
  const cleaned = value.replace(/[,\s$]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const minor = Math.round(Number(cleaned) * 100);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}

export function formatMinor(minor: number, currencyCode: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency: currencyCode }).format(minor / 100);
}

export function formatDay(isoDate: string) {
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })
    .format(new Date(`${isoDate}T00:00:00Z`));
}

/** Rent for part of one month: the monthly rent times the days occupied over the days in that month. */
export function proratedMinor(monthlyMinor: number, fromIso: string, toIso: string) {
  const from = new Date(`${fromIso}T00:00:00Z`);
  const to = new Date(`${toIso}T00:00:00Z`);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to < from) return null;
  if (from.getUTCFullYear() !== to.getUTCFullYear() || from.getUTCMonth() !== to.getUTCMonth()) return null;
  const daysInMonth = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 0)).getUTCDate();
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  return { days, daysInMonth, amountMinor: Math.round((monthlyMinor * days) / daysInMonth) };
}
