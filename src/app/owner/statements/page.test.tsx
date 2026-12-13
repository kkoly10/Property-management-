import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import OwnerStatementsPage from "./page";

const { history } = vi.hoisted(() => ({ history: vi.fn() }));
vi.mock("@/lib/data/owner-statement-history", () => ({ getOwnerPortalStatementHistory: history }));
vi.mock("next/navigation", () => ({ usePathname: () => "/owner/statements" }));

const originalId = "91000000-0000-4000-8000-000000000001";
const cursor = "91000000-0000-4000-8000-000000000002";
const statement = { statementSnapshotId: originalId, ownerName: "Fixture ownership", propertyName: "Fixture court",
  periodStart: "2026-11-01", periodEnd: "2026-11-30", finalizedAt: "2026-12-01T10:00:00Z",
  versionNumber: 1, currencyCode: "CAD", netOwnerPositionMinor: 55000 };

afterEach(() => { cleanup(); history.mockReset(); });

async function open(input: { lang?: string | string[]; after?: string | string[] }) {
  return render(await OwnerStatementsPage({ searchParams: Promise.resolve(input) }));
}

it("carries Mexican Spanish through exact row and pagination links without changing the cursor read", async () => {
  history.mockResolvedValue({ mode: "ready", items: [statement], nextId: originalId });
  await open({ lang: "es-MX", after: `owner-statements.${cursor}` });
  expect(history).toHaveBeenCalledExactlyOnceWith(cursor);
  expect(screen.getByRole("heading", { name: "Historial de estados de cuenta" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  const list = screen.getByRole("list", { name: "Estados de cuenta finalizados del propietario" });
  expect(within(list).getByRole("link")).toHaveAttribute("href", `/owner/statements/${originalId}?lang=es-MX`);
  expect(within(list).getByText("Posición neta del propietario · CAD")).toBeVisible();
  const nav = screen.getByRole("navigation", { name: "Páginas" });
  const next = new URL(within(nav).getByRole("link", { name: "Página siguiente" }).getAttribute("href")!, "https://crecy.invalid");
  expect([...next.searchParams]).toEqual([["view", "owner-statements"], ["lang", "es-MX"], ["after", `owner-statements.${originalId}`]]);
  expect(within(nav).getByRole("link", { name: "Primera página" })).toHaveAttribute("href", "/owner/statements?view=owner-statements&lang=es-MX");
});

it("rejects a malformed cursor with a localized reset link and no read", async () => {
  await open({ lang: "es-MX", after: ["invalid", "duplicate"] });
  expect(history).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("Esta página de estados de cuenta no está disponible");
  expect(screen.getByRole("link", { name: "Volver a la primera página" })).toHaveAttribute("href", "/owner/statements?lang=es-MX");
});

it("uses English when the language is ambiguous and distinguishes an unavailable history", async () => {
  history.mockResolvedValue({ mode: "unavailable" });
  await open({ lang: ["es-MX", "en-US"] });
  expect(screen.getByRole("heading", { name: "Statement history" }).closest("[lang]")).toHaveAttribute("lang", "en-US");
  expect(screen.getByRole("alert")).toHaveTextContent("Statement history unavailable");
  expect(screen.queryByText("No finalized statements")).not.toBeInTheDocument();
});
