/**
 * Money columns in an import source.
 *
 * Every lease-bearing import command validates rent and opening balances as `^[0-9]+$` MINOR units,
 * and the spreadsheet column used to flow straight into that check. A landlord who typed 1850 into a
 * "Rent" column therefore imported a $18.50 lease. Rent rolls are written in dollars, so the
 * conversion happens here, once, before the rows are stored on the job — the database commands are
 * unchanged and still only ever see whole minor units.
 *
 * The rule, which the mapping screen repeats to the operator:
 *
 *   * A recognized money column (Rent, Monthly rent, Opening balance, Balance, …) is read as DOLLARS
 *     (or pesos — USD, CAD and MXN all have two decimal places): 1850, 1,850.00, $1,850 and 1850.5 are
 *     all accepted. 185000 is $185,000.00 — a number is never guessed to be cents.
 *   * A column whose header says it holds cents — "Rent (cents)", "Rent amount minor" — is read as
 *     whole minor units and must not carry decimals or a currency sign.
 *   * Anything ambiguous (1.850,00, 1,85, 1 850, 12.345, USD 1850, N/A) is rejected with the row and
 *     column named. Nothing is rounded except binary-float noise from a spreadsheet cell
 *     (1850.0999999999999 is 1850.10).
 *
 * Because rows are converted when the job is created but the column mapping is chosen afterwards, a
 * money field may only be mapped to a column this module recognized — mapping rent to some other
 * column would read unconverted text as minor units again. Both the mapping screen and the validate
 * route enforce that through {@link importMoneyColumns}.
 */

export type ImportMoneyField = "rentAmountMinor" | "openingBalanceMinor";
export type ImportMoneyUnit = "major" | "minor";
export type ImportMoneyColumn = { header: string; field: ImportMoneyField; unit: ImportMoneyUnit };

export const importMoneyFields: readonly ImportMoneyField[] = ["rentAmountMinor", "openingBalanceMinor"];

const moneyFieldsByImportType: Record<string, readonly ImportMoneyField[]> = {
  leases: ["rentAmountMinor", "openingBalanceMinor"],
  combined: ["rentAmountMinor", "openingBalanceMinor"],
  opening_balances: ["openingBalanceMinor"],
};

/** Base header names per field, after unit words ("cents", "USD", "$") are stripped. */
export const importMoneyHeaderNames: Record<ImportMoneyField, readonly string[]> = {
  rentAmountMinor: ["rent", "rent amount", "monthly rent", "current rent", "lease rent", "rent per month"],
  openingBalanceMinor: ["opening balance", "balance", "opening", "starting balance", "current balance", "balance due"],
};

const minorUnitWords = new Set(["minor", "cents", "centavos"]);
const unitWords = new Set(["minor", "cents", "centavos", "units", "in", "usd", "cad", "mxn", "dollars", "pesos"]);

/** Which money field a header names, and in which unit — or null for any other column. */
export function classifyImportMoneyHeader(header: string): { field: ImportMoneyField; unit: ImportMoneyUnit } | null {
  const words = header.toLocaleLowerCase().replace(/[_\-()[\]$]+/g, " ").split(/\s+/).filter(Boolean);
  const base = words.filter((word) => !unitWords.has(word)).join(" ");
  const unit: ImportMoneyUnit = words.some((word) => minorUnitWords.has(word)) ? "minor" : "major";
  for (const field of importMoneyFields) {
    if (importMoneyHeaderNames[field].includes(base)) return { field, unit };
  }
  return null;
}

export function importMoneyFieldsFor(importType: string): readonly ImportMoneyField[] {
  return Object.hasOwn(moneyFieldsByImportType, importType) ? moneyFieldsByImportType[importType] : [];
}

/** The source columns this import type converts, in header order. */
export function importMoneyColumns(importType: string, headers: readonly string[]): ImportMoneyColumn[] {
  const fields = importMoneyFieldsFor(importType);
  return headers.flatMap((header) => {
    const classified = classifyImportMoneyHeader(header);
    return classified && fields.includes(classified.field) ? [{ header, ...classified }] : [];
  });
}

const fieldLabels: Record<ImportMoneyField, string> = { rentAmountMinor: "Rent", openingBalanceMinor: "Opening balance" };

/** The recognized column names for a money field, for the mapping hint and refusal message. */
export function importMoneyHeaderHint(field: ImportMoneyField) {
  return importMoneyHeaderNames[field].slice(0, 3).map((name) => `“${name[0].toLocaleUpperCase()}${name.slice(1)}”`).join(", ");
}

/**
 * A refusal message when a money field is mapped to a column that was not converted at upload, else
 * null. The validate route calls this before the command so unconverted text can never be read as cents.
 */
export function unconvertedMoneyMapping(importType: string, headers: readonly string[], mapping: Record<string, string>) {
  const columns = importMoneyColumns(importType, headers);
  for (const field of importMoneyFieldsFor(importType)) {
    const column = mapping[field]?.trim();
    if (!column) continue;
    if (!columns.some((candidate) => candidate.field === field && candidate.header === column)) {
      return `${fieldLabels[field]} can only come from a column named ${importMoneyHeaderHint(field)} or similar, so its dollar amounts are read correctly. Rename the “${column.slice(0, 60)}” column and upload the file again.`;
    }
  }
  return null;
}

export type ImportAmountProblem ="format" | "precision" | "negative" | "range" | "minorFormat";
export type ImportAmountResult = { ok: true; minor: string } | { ok: false; problem: ImportAmountProblem };

const maximumMinor = BigInt(Number.MAX_SAFE_INTEGER);
const groupedOrPlain = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d+))?$/;
const scientific = /^\d+(?:\.\d+)?e[+-]?\d+$/i;

/**
 * One spreadsheet amount as a whole number of minor units, written as a decimal string.
 *
 * Exact arithmetic on the digits (BigInt), never `Number(x) * 100`, so 0.29 cannot become 28.
 */
export function parseImportAmount(raw: string, { unit, allowNegative }: { unit: ImportMoneyUnit; allowNegative: boolean }): ImportAmountResult {
  let text = raw.trim();
  let negative = false;
  // One sign, written once: (1,850.00) accounting style, -1850, -$1,850 or $-1,850.
  const accounting = /^\((.*)\)$/.exec(text);
  if (accounting) { negative = true; text = accounting[1].trim(); }
  const takeMinus = () => {
    if (!text.startsWith("-")) return true;
    if (negative) return false;
    negative = true;
    text = text.slice(1).trim();
    return true;
  };
  if (!takeMinus()) return { ok: false, problem: "format" };

  if (unit === "minor") {
    // A cents column names its unit in the header; a currency sign or real decimals contradict it.
    const match = groupedOrPlain.exec(text);
    if (!match || (match[1] && /[1-9]/.test(match[1]))) return { ok: false, problem: "minorFormat" };
    return finish(BigInt(text.split(".")[0].replaceAll(",", "")), negative, allowNegative);
  }

  const currency = /^(?:US|CA|C|MX)?\$\s*/i.exec(text);
  if (currency) text = text.slice(currency[0].length);
  if (!takeMinus()) return { ok: false, problem: "format" };

  if (scientific.test(text)) return fromFloat(Number(text), negative, allowNegative);
  const match = groupedOrPlain.exec(text);
  if (!match) return { ok: false, problem: "format" };
  const [whole, fraction = ""] = text.replaceAll(",", "").split(".");
  if (fraction.length <= 2 || /^\d{2}0+$/.test(fraction)) {
    return finish(BigInt(whole) * BigInt(100) + BigInt(fraction.slice(0, 2).padEnd(2, "0")), negative, allowNegative);
  }
  // Three or more meaningful decimals: only binary-float noise from a spreadsheet cell is tolerated.
  if (text.includes(",") || fraction.length < 10) return { ok: false, problem: "precision" };
  return fromFloat(Number(text), negative, allowNegative);
}

function fromFloat(value: number, negative: boolean, allowNegative: boolean): ImportAmountResult {
  if (!Number.isFinite(value)) return { ok: false, problem: "format" };
  const cents = value * 100;
  const rounded = Math.round(cents);
  if (!Number.isSafeInteger(rounded)) return { ok: false, problem: "range" };
  if (Math.abs(cents - rounded) > 1e-6) return { ok: false, problem: "precision" };
  return finish(BigInt(rounded), negative, allowNegative);
}

function finish(minor: bigint, negative: boolean, allowNegative: boolean): ImportAmountResult {
  if (minor > maximumMinor) return { ok: false, problem: "range" };
  if (negative && minor !== BigInt(0) && !allowNegative) return { ok: false, problem: "negative" };
  return { ok: true, minor: (negative && minor !== BigInt(0) ? -minor : minor).toString() };
}

export type ImportAmountIssue = { row: number; column: string; value: string; problem: ImportAmountProblem };

/**
 * Convert every recognized money column of every row to minor units.
 *
 * Blank cells stay blank (the command decides whether the field is required). Returns the issues
 * instead of the rows when any cell is not a clear amount, so no job is created from a file whose
 * amounts would have to be guessed.
 */
export function normalizeImportMoney(importType: string, headers: readonly string[], rows: ReadonlyArray<Record<string, string>>):
  { ok: true; rows: Array<Record<string, string>>; columns: ImportMoneyColumn[] } | { ok: false; issues: ImportAmountIssue[]; columns: ImportMoneyColumn[] } {
  const columns = importMoneyColumns(importType, headers);
  if (!columns.length) return { ok: true, rows: rows.map((row) => ({ ...row })), columns };
  const issues: ImportAmountIssue[] = [];
  const converted = rows.map((row, index) => {
    const next = { ...row };
    for (const column of columns) {
      const value = (row[column.header] ?? "").trim();
      if (!value) continue;
      const parsed = parseImportAmount(value, { unit: column.unit, allowNegative: column.field === "openingBalanceMinor" });
      if (parsed.ok) next[column.header] = parsed.minor;
      else issues.push({ row: index + 1, column: column.header, value, problem: parsed.problem });
    }
    return next;
  });
  return issues.length ? { ok: false, issues, columns } : { ok: true, rows: converted, columns };
}

const problemText: Record<ImportAmountProblem, string> = {
  format: "is not a clear amount",
  precision: "has more than two decimal places",
  negative: "cannot be negative",
  range: "is too large",
  minorFormat: "must be a whole number of cents because the column header says cents",
};

/** The 422 message for a file whose amounts are ambiguous: the first few cells, then how to write them. */
export function describeImportAmountIssues(issues: readonly ImportAmountIssue[]) {
  const shown = issues.slice(0, 5).map((issue) =>
    `data row ${issue.row}, “${issue.column}”: “${issue.value.slice(0, 40)}” ${problemText[issue.problem]}`);
  const more = issues.length > shown.length ? ` (and ${issues.length - shown.length} more)` : "";
  return `Some amounts could not be read: ${shown.join("; ")}${more}. Write amounts in dollars like 1850, 1,850.00 or $1,850, then upload the file again.`;
}

const currencyCodes = new Set(["USD", "CAD", "MXN"]);

/** A stored minor-unit amount as the operator typed it: $1,850.00, or 1,850.00 when the currency is unknown. */
export function formatImportMinor(minor: string, currencyCode: string | null | undefined) {
  if (!/^-?\d+$/.test(minor)) return minor;
  const value = BigInt(minor);
  const negative = value < BigInt(0);
  const absolute = negative ? -value : value;
  const whole = (absolute / BigInt(100)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const cents = (absolute % BigInt(100)).toString().padStart(2, "0");
  const code = currencyCode?.trim().toUpperCase() ?? "";
  const symbol = currencyCodes.has(code) ? "$" : "";
  const suffix = currencyCodes.has(code) ? ` ${code}` : "";
  return `${negative ? "-" : ""}${symbol}${whole}.${cents}${suffix}`;
}

/**
 * The few source cells the row review shows: the first four ordinary columns, then every money
 * column formatted back into dollars, so the operator sees $1,850.00 rather than the stored 185000.
 */
/**
 * A row's heading: the property and unit it describes, or else the person, read through the column
 * mapping. The stored source row comes back with its columns in no useful order (shortest name first),
 * so "the first column" was often the city; before a mapping exists, a "property name" / "unit" header
 * is recognized whatever its case.
 */
export function importRowTitle(source: Record<string, string>, mappedColumns: Record<string, string> = {}): string | null {
  const mapped = (field: string) => {
    const header = mappedColumns[field];
    return (header ? source[header]?.trim() : "") || null;
  };
  const named = (...names: string[]) => {
    const header = Object.keys(source).find((key) => names.includes(key.trim().toLocaleLowerCase().replaceAll("_", " ")));
    return (header ? source[header]?.trim() : "") || null;
  };
  const place = [mapped("propertyName") ?? named("property name", "property"), mapped("unitCode") ?? named("unit code", "unit")]
    .filter(Boolean).join(" · ");
  if (place) return place;
  const person = [mapped("firstName") ?? mapped("primaryFirstName"), mapped("lastName") ?? mapped("primaryLastName")]
    .filter(Boolean).join(" ");
  return person || mapped("householdName") || mapped("addressLine1") || mapped("email") || mapped("primaryEmail");
}

export function importRowPreview(importType: string, headers: readonly string[], source: Record<string, string>, mappedColumns: Record<string, string> = {}) {
  const money = importMoneyColumns(importType, headers);
  const moneyHeaders = new Set(money.map((column) => column.header));
  const currencyHeader = mappedColumns.currencyCode
    ?? headers.find((header) => ["currency", "currency code"].includes(header.trim().toLocaleLowerCase()));
  const currency = currencyHeader ? source[currencyHeader] : null;
  const plain = Object.entries(source).filter(([key]) => !moneyHeaders.has(key)).slice(0, 4);
  const amounts = money.flatMap(({ header }) => source[header] ? [[header, formatImportMinor(source[header], currency)] as const] : []);
  return [...plain, ...amounts].map(([key, value]) => `${key}: ${value}`).join(" · ");
}
