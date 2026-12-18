import { describe, expect, it } from "vitest";
import {
  classifyImportMoneyHeader, describeImportAmountIssues, formatImportMinor, importMoneyColumns, normalizeImportMoney,
  importRowPreview, importRowTitle, parseImportAmount, unconvertedMoneyMapping,
} from "./money";

const dollars = (raw: string, allowNegative = false) => parseImportAmount(raw, { unit: "major", allowNegative });
const cents = (raw: string, allowNegative = false) => parseImportAmount(raw, { unit: "minor", allowNegative });

describe("parseImportAmount — dollar columns", () => {
  it.each([
    ["1850", "185000"], ["1,850.00", "185000"], ["$1,850", "185000"], ["$ 1,850.5", "185050"], ["1850.05", "185005"],
    ["0.29", "29"], ["0", "0"], ["CA$1,200", "120000"], ["MX$9,500.00", "950000"], ["1850.000", "185000"],
    ["12,345,678.90", "1234567890"], ["01850", "185000"],
  ])("reads %s as %s minor units", (raw, minor) => {
    expect(dollars(raw)).toEqual({ ok: true, minor });
  });

  it("reads a number that looks like cents as dollars — 185000 is $185,000.00, never $1,850.00", () => {
    expect(dollars("185000")).toEqual({ ok: true, minor: "18500000" });
  });

  it("tolerates binary-float noise from a spreadsheet cell but nothing else", () => {
    expect(dollars("1850.0999999999999")).toEqual({ ok: true, minor: "185010" });
    expect(dollars("1.85E+3")).toEqual({ ok: true, minor: "185000" });
    expect(dollars("12.345")).toEqual({ ok: false, problem: "precision" });
    expect(dollars("0.12345678901")).toEqual({ ok: false, problem: "precision" });
  });

  it.each(["1.850,00", "1,85", "1 850", "USD 1850", "1850 USD", "N/A", "-", "$", "1,8500", "+1850", "--5", "(-5)", ".50", "1e"])(
    "rejects the ambiguous value %s", (raw) => {
      expect(dollars(raw, true).ok).toBe(false);
    });

  it("allows a negative only where the field allows one", () => {
    expect(dollars("-425.00")).toEqual({ ok: false, problem: "negative" });
    expect(dollars("-425.00", true)).toEqual({ ok: true, minor: "-42500" });
    expect(dollars("($425.00)", true)).toEqual({ ok: true, minor: "-42500" });
    expect(dollars("-$425", true)).toEqual({ ok: true, minor: "-42500" });
    expect(dollars("$-425", true)).toEqual({ ok: true, minor: "-42500" });
    expect(dollars("-0", false)).toEqual({ ok: true, minor: "0" });
  });

  it("rejects amounts beyond exact integer range", () => {
    expect(dollars("999999999999999999")).toEqual({ ok: false, problem: "range" });
  });
});

describe("parseImportAmount — cents columns", () => {
  it("reads whole cents and refuses decimals or a currency sign", () => {
    expect(cents("185000")).toEqual({ ok: true, minor: "185000" });
    expect(cents("185,000")).toEqual({ ok: true, minor: "185000" });
    expect(cents("185000.00")).toEqual({ ok: true, minor: "185000" });
    expect(cents("1850.50")).toEqual({ ok: false, problem: "minorFormat" });
    expect(cents("$185000")).toEqual({ ok: false, problem: "minorFormat" });
    expect(cents("-42500", true)).toEqual({ ok: true, minor: "-42500" });
  });
});

describe("money column recognition", () => {
  it.each([
    ["Rent", "rentAmountMinor", "major"], ["Monthly Rent", "rentAmountMinor", "major"], ["Rent ($)", "rentAmountMinor", "major"],
    ["Rent (USD)", "rentAmountMinor", "major"], ["rent_amount", "rentAmountMinor", "major"],
    ["Rent (cents)", "rentAmountMinor", "minor"], ["Rent Amount Minor", "rentAmountMinor", "minor"],
    ["Opening Balance", "openingBalanceMinor", "major"], ["Balance", "openingBalanceMinor", "major"], ["Opening", "openingBalanceMinor", "major"],
    ["Opening balance minor", "openingBalanceMinor", "minor"],
  ])("classifies %s", (header, field, unit) => {
    expect(classifyImportMoneyHeader(header)).toEqual({ field, unit });
  });

  it.each(["Rent Frequency", "Unit", "Bedrooms", "Amount", "Rent Start"])("ignores %s", (header) => {
    expect(classifyImportMoneyHeader(header)).toBeNull();
  });

  it("converts only the legs that carry money", () => {
    const headers = ["Property", "Unit", "Rent", "Balance", "Bedrooms"];
    expect(importMoneyColumns("portfolio", headers)).toEqual([]);
    expect(importMoneyColumns("residents", headers)).toEqual([]);
    expect(importMoneyColumns("opening_balances", headers).map((column) => column.header)).toEqual(["Balance"]);
    expect(importMoneyColumns("combined", headers).map((column) => column.header)).toEqual(["Rent", "Balance"]);
  });
});

describe("normalizeImportMoney", () => {
  const headers = ["Unit", "Rent", "Opening Balance", "Bedrooms"];

  it("converts recognized money columns and leaves every other cell untouched", () => {
    const result = normalizeImportMoney("leases", headers, [
      { Unit: "101", Rent: "$1,850.00", "Opening Balance": "", Bedrooms: "2" },
      { Unit: "102", Rent: "2100", "Opening Balance": "(125.50)", Bedrooms: "1.5" },
    ]);
    expect(result).toMatchObject({ ok: true, rows: [
      { Unit: "101", Rent: "185000", "Opening Balance": "", Bedrooms: "2" },
      { Unit: "102", Rent: "210000", "Opening Balance": "-12550", Bedrooms: "1.5" },
    ] });
  });

  it("reports every ambiguous cell with its row and column instead of guessing", () => {
    const result = normalizeImportMoney("leases", headers, [
      { Unit: "101", Rent: "1.850,00", "Opening Balance": "0", Bedrooms: "2" },
      { Unit: "102", Rent: "-1850", "Opening Balance": "12.345", Bedrooms: "2" },
    ]);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toEqual([
      { row: 1, column: "Rent", value: "1.850,00", problem: "format" },
      { row: 2, column: "Rent", value: "-1850", problem: "negative" },
      { row: 2, column: "Opening Balance", value: "12.345", problem: "precision" },
    ]);
    expect(describeImportAmountIssues(result.issues)).toMatch(/data row 1, “Rent”: “1\.850,00” is not a clear amount/);
  });

  it("is deterministic, so a retried upload hashes to the same job request", () => {
    const rows = [{ Unit: "101", Rent: "1,850", "Opening Balance": "", Bedrooms: "2" }];
    expect(normalizeImportMoney("combined", headers, rows)).toEqual(normalizeImportMoney("combined", headers, rows));
    expect(rows[0].Rent).toBe("1,850");
  });
});

describe("formatImportMinor", () => {
  it("shows stored minor units as the dollars an operator typed", () => {
    expect(formatImportMinor("185000", "USD")).toBe("$1,850.00 USD");
    expect(formatImportMinor("-12550", "cad")).toBe("-$125.50 CAD");
    expect(formatImportMinor("5", null)).toBe("0.05");
    expect(formatImportMinor("not a number", "USD")).toBe("not a number");
  });
});

describe("importRowPreview", () => {
  it("shows converted amounts as dollars in the currency the row names", () => {
    const headers = ["Property Name", "Unit", "First", "Last", "Start", "Rent", "Currency", "Opening Balance"];
    const source = { "Property Name": "Maple", Unit: "101", First: "Ana", Last: "Diaz", Start: "2026-01-01", Rent: "185000", Currency: "USD", "Opening Balance": "" };
    expect(importRowPreview("combined", headers, source))
      .toBe("Property Name: Maple · Unit: 101 · First: Ana · Last: Diaz · Rent: $1,850.00 USD");
    expect(importRowPreview("portfolio", headers, source)).toBe("Property Name: Maple · Unit: 101 · First: Ana · Last: Diaz");
  });
});

describe("importRowTitle", () => {
  // Stored rows come back shortest column name first, so the city used to lead.
  const source = { City: "Richmond", "Unit code": "1A", "Property name": "Willow Flats", "Primary resident first name": "Morgan", "Primary resident last name": "Tester" };

  it("names the property and unit through the mapping, not the first column", () => {
    expect(importRowTitle(source, { propertyName: "Property name", unitCode: "Unit code", locality: "City" })).toBe("Willow Flats · 1A");
  });

  it("recognizes a property name header of any case before anything is mapped", () => {
    expect(importRowTitle(source)).toBe("Willow Flats · 1A");
  });

  it("falls back to the person for a residents file", () => {
    expect(importRowTitle({ Email: "a@b.test", First: "Ana", Last: "Diaz" }, { firstName: "First", lastName: "Last", email: "Email" })).toBe("Ana Diaz");
  });

  it("returns null when nothing identifies the row", () => {
    expect(importRowTitle({ City: "Richmond" })).toBeNull();
  });
});

describe("unconvertedMoneyMapping", () => {
  const headers = ["Unit", "Rent", "Amount", "Balance"];
  it("allows only the columns converted at upload", () => {
    expect(unconvertedMoneyMapping("leases", headers, { rentAmountMinor: "Rent", openingBalanceMinor: "Balance" })).toBeNull();
    expect(unconvertedMoneyMapping("leases", headers, { rentAmountMinor: "Amount" })).toMatch(/Rent can only come from a column named “Rent”/);
    expect(unconvertedMoneyMapping("leases", headers, { openingBalanceMinor: "Rent" })).toMatch(/Opening balance can only come from/);
    expect(unconvertedMoneyMapping("portfolio", headers, { rentAmountMinor: "Amount" })).toBeNull();
    expect(unconvertedMoneyMapping("leases", headers, { rentAmountMinor: " " })).toBeNull();
  });
});
