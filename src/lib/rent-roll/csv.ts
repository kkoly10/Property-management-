import { agingRows, type RentRollReport } from "@/lib/data/rent-roll";

// Same rules as the owner statement CSV: RFC 4180 quoting, and text a person typed is prefixed with an
// apostrophe when it starts like a spreadsheet formula (OWASP CSV injection). Amounts are plain numbers.
const esc = (value: string) => /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
const txt = (value: string | null | undefined) => esc(/^[=+\-@\t\r]/.test(value ?? "") ? `'${value}` : value ?? "");
const amount = (minorValue: number | null | undefined) => minorValue === null || minorValue === undefined ? "" : (minorValue / 100).toFixed(2);
const num = (value: number | null | undefined) => value === null || value === undefined ? "" : String(value);

const STATUS: Record<string, string> = {
  scheduled: "Moving in", active: "Current", notice_given: "Notice given", move_out_in_progress: "Moving out", closed: "Moved out",
};
export const tenancyStatusLabel = (status: string) => STATUS[status] ?? status;

export function rentRollToCsv(report: RentRollReport): string {
  const header = ["Property", "Unit", "Unit status", "Bedrooms", "Bathrooms", "Square feet", "Resident", "Status", "Move-in",
    "Lease start", "Lease end", "Rent", "Rent frequency", "Deposit held", "Balance owed", "Credit", "Currency", "As of"];
  const rows = report.units.map((unit) => {
    const t = unit.tenancy;
    return [txt(unit.propertyName), txt(unit.unitCode), unit.unitStatus, num(unit.bedrooms), num(unit.bathrooms), num(unit.squareFeet),
      txt(t?.householdName ?? "Vacant"), t ? tenancyStatusLabel(t.status) : "Vacant", t?.moveInDate ?? "",
      t?.leaseStartDate ?? "", t ? t.leaseEndDate ?? "Month to month" : "", amount(t?.rentMinor), t?.rentCadence ?? "",
      amount(t?.depositHeldMinor), amount(t?.balanceMinor), amount(t?.creditMinor), t?.currencyCode ?? "", unit.asOf].join(",");
  });
  return [header.join(","), ...rows].join("\r\n") + "\r\n";
}

export function agingToCsv(report: RentRollReport): string {
  const header = ["Property", "Unit", "Resident", "Status", "Not yet due", "1-30 days", "31-60 days", "61-90 days", "Over 90 days",
    "Balance owed", "Credit", "Oldest days late", "Currency", "As of"];
  const rows = agingRows(report).map(({ propertyName, unitCode, asOf, tenancy: t }) => [txt(propertyName), txt(unitCode), txt(t.householdName),
    tenancyStatusLabel(t.status), amount(t.aging.notDueMinor), amount(t.aging.days1To30Minor), amount(t.aging.days31To60Minor),
    amount(t.aging.days61To90Minor), amount(t.aging.over90Minor), amount(t.balanceMinor), amount(t.creditMinor),
    num(t.oldestDaysLate && t.oldestDaysLate > 0 ? t.oldestDaysLate : null), t.currencyCode, asOf].join(","));
  return [header.join(","), ...rows].join("\r\n") + "\r\n";
}

export const rentRollCsvFilename = (view: "rent-roll" | "aging", generatedAt: string) =>
  `${view === "aging" ? "receivable-aging" : "rent-roll"}-${generatedAt.slice(0, 10)}.csv`;
