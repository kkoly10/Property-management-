import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import type { RentRollReport } from "@/lib/data/rent-roll";
import { agingToCsv, rentRollCsvFilename, rentRollToCsv } from "./csv";

const tenancy = (id: string, status: "active" | "closed", name: string, balance: number, notDue = 0) => ({
  tenancyId: id, status, householdName: name, moveInDate: "2026-01-01", moveOutDate: status === "closed" ? "2026-10-31" : null,
  leaseStartDate: "2026-01-01", leaseEndDate: null, monthToMonth: true, currencyCode: "USD" as const, rentMinor: 120000, rentCadence: "monthly",
  depositHeldMinor: 120000, balanceMinor: balance, creditMinor: 0,
  aging: { notDueMinor: notDue, days1To30Minor: balance - notDue, days31To60Minor: 0, days61To90Minor: 0, over90Minor: 0 }, oldestDaysLate: balance ? 12 : null,
});
const place = { propertyId: "10000000-0000-4000-8000-000000000001", propertyName: "Oak, \"North\" Lot", asOf: "2026-12-18" };
const report: RentRollReport = {
  organizationId: "10000000-0000-4000-8000-000000000000", generatedAt: "2026-12-18T15:00:00Z",
  units: [
    { ...place, unitId: "10000000-0000-4000-8000-000000000011", unitCode: "1A", unitStatus: "active", bedrooms: 2, bathrooms: 1, squareFeet: 800,
      tenancy: tenancy("10000000-0000-4000-8000-000000000021", "active", "=HYPERLINK(\"x\")", 130000, 10000) },
    { ...place, unitId: "10000000-0000-4000-8000-000000000012", unitCode: "1B", unitStatus: "active", bedrooms: null, bathrooms: null, squareFeet: null, tenancy: null },
    { ...place, unitId: "10000000-0000-4000-8000-000000000013", unitCode: "1C", unitStatus: "active", bedrooms: 1, bathrooms: 1, squareFeet: 500,
      tenancy: tenancy("10000000-0000-4000-8000-000000000022", "active", "Paid Up", 0) },
  ],
  formerTenancies: [{ ...place, unitId: "10000000-0000-4000-8000-000000000011", unitCode: "1A",
    tenancy: tenancy("10000000-0000-4000-8000-000000000023", "closed", "Former Resident", 45000) }],
};

describe("rent roll CSV", () => {
  it("lists every unit, vacant ones included, with formulas neutralized and commas quoted", () => {
    const lines = rentRollToCsv(report).trimEnd().split("\r\n");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toContain(`"Oak, ""North"" Lot",1A`);
    expect(lines[1]).toContain(`"'=HYPERLINK(""x"")",Current`);
    expect(lines[1]).toContain("Month to month,1200.00,monthly,1200.00,1300.00,0.00,USD,2026-12-18");
    expect(lines[2]).toContain(",1B,active,,,,Vacant,Vacant,");
  });

  it("ages only residents who owe or hold credit, former residents last", () => {
    const lines = agingToCsv(report).trimEnd().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(`1A,"'=HYPERLINK(""x"")",Current`);
    expect(lines[2]).toContain("1A,Former Resident,Moved out");
    expect(lines.join("\n")).not.toContain("Paid Up");
    expect(lines[1]).toContain("Current,100.00,1200.00,0.00,0.00,0.00,1300.00,0.00,12,USD");
    expect(lines[2]).toContain("Moved out,0.00,450.00");
    expect(rentRollCsvFilename("aging", report.generatedAt)).toBe("receivable-aging-2026-12-18.csv");
  });
});
