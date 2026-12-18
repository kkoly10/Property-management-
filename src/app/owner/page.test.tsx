import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OwnerStatementSummary } from "@/lib/data/owner-statements";
import OwnerHomePage from "./page";

const { getStatements, getApprovals, getOccupancy } = vi.hoisted(() => ({
  getStatements: vi.fn(),
  getApprovals: vi.fn(),
  getOccupancy: vi.fn(),
}));

vi.mock("@/lib/data/owner-statements", () => ({ getOwnerStatementWorkspace: getStatements }));
vi.mock("@/lib/data/owner-approvals", () => ({ getOwnerApprovalWorkspace: getApprovals }));
vi.mock("@/lib/data/owner-occupancy", () => ({ getOwnerPropertyOccupancy: getOccupancy }));
vi.mock("@/lib/data/announcements", () => ({
  getRecipientAnnouncementPreview: async () => ({ mode: "ready", items: [], total: 0 }),
}));
vi.mock("@/components/owner/owner-shell", () => ({
  OwnerShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));

const statement: OwnerStatementSummary = {
  statementSnapshotId: "70000000-0000-4000-8000-000000000001",
  statementSeriesId: "70000000-0000-4000-8000-000000000002",
  versionNumber: 2,
  ownerEntityId: "70000000-0000-4000-8000-000000000003",
  ownerName: "Camila Rivera",
  propertyId: "70000000-0000-4000-8000-000000000004",
  propertyName: "North Court",
  periodStart: "2026-11-01",
  periodEnd: "2026-11-30",
  currencyCode: "CAD",
  incomeMinor: 120035,
  expenseMinor: 65010,
  managementFeeMinor: 5000,
  netOwnerPositionMinor: 55025,
  remittedMinor: 20000,
  ownerPayableMinor: 35025,
  finalizedAt: "2026-12-01T09:00:00Z",
  sha256Hex: "1".repeat(64),
};

async function open(lang?: string | string[]) {
  render(await OwnerHomePage({ searchParams: Promise.resolve({ lang }) }));
}

beforeEach(() => {
  getStatements.mockReset().mockResolvedValue({ mode: "ready", items: [], remittances: [] });
  getApprovals.mockReset().mockResolvedValue({ mode: "ready", summary: { pending: 0 }, items: [] });
  getOccupancy.mockReset().mockResolvedValue({ mode: "unavailable", items: [] });
});

it("shows how many units are rented today for each owned property", async () => {
  getOccupancy.mockResolvedValue({ mode: "ready", items: [
    { propertyId: statement.propertyId, propertyName: "North Court", totalUnits: 8, occupiedUnits: 7, vacantUnits: 1 },
  ] });
  await open("es-MX");

  const list = within(screen.getByRole("list", { name: "Ocupación hoy" }));
  expect(list.getByText("North Court")).toBeVisible();
  expect(list.getByText("7 de 8 unidades rentadas")).toBeVisible();
  expect(list.getByText("1 vacante")).toBeVisible();
});

it("leaves occupancy out when it cannot be read", async () => {
  await open();
  expect(screen.queryByRole("list", { name: "Occupancy today" })).not.toBeInTheDocument();
});

afterEach(cleanup);

it("shows Spanish labels around the same named owner, finalized statement, exact amounts, currency, and link", async () => {
  getStatements.mockResolvedValue({ mode: "ready", items: [statement], remittances: [] });
  await open("es-MX");

  const heading = screen.getByRole("heading", { name: "Resumen del propietario" });
  expect(heading.closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByText(statement.ownerName, { exact: true })).toBeVisible();
  const financialSummary = screen.getByRole("region", { name: "Resumen financiero del propietario" });
  expect(financialSummary).toHaveTextContent("· CAD");
  expect(within(financialSummary).getByText("Saldo actual a pagar al propietario")).toBeVisible();
  expect(Array.from(financialSummary.querySelectorAll("[data-financial-value]"), (value) => value.textContent)).toEqual(
    [550.25, 1200.35, 650.1, 350.25].map((amount) =>
      new Intl.NumberFormat("es-MX", { style: "currency", currency: "CAD" }).format(amount),
    ),
  );
  const recent = screen.getByRole("region", { name: "Estados de cuenta recientes" });
  expect(within(recent).getByLabelText("Abrir estado de cuenta de North Court")).toHaveAttribute(
    "href", `/owner/statements/${statement.statementSnapshotId}?lang=es-MX`,
  );
  expect(getStatements).toHaveBeenCalledExactlyOnceWith();
  expect(getApprovals).toHaveBeenCalledExactlyOnceWith("pending", null, 5);
});

it("shows the localized empty state for a connected owner with no finalized records", async () => {
  await open("es-MX");

  expect(screen.getByText("Todavía no hay un estado de cuenta finalizado.")).toBeVisible();
  expect(screen.getByText("No hay distribuciones registradas")).toBeVisible();
  expect(screen.getByRole("link", { name: "Historial de distribuciones" })).toHaveAttribute("href", "/owner/distributions?lang=es-MX");
  expect(screen.getByRole("link", { name: "Ver historial de estados de cuenta" })).toHaveAttribute("href", "/owner/statements?lang=es-MX");
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("carries Spanish to the scoped approvals and account preferences", async () => {
  const approvalId = "70000000-0000-4000-8000-000000000005";
  getApprovals.mockResolvedValue({ mode: "ready", summary: { pending: 1 }, items: [{
    approvalRequestId: approvalId, scope: "Replace the fixture valve", propertyName: "North Court", unitCode: "302",
    ownerName: statement.ownerName, workOrderReference: "WO-TEST", amountMinor: 12500, currencyCode: "CAD",
    requestedAt: "2026-12-01T09:00:00Z",
  }] });
  await open("es-MX");

  expect(screen.getByRole("link", { name: "Ver aprobaciones" })).toHaveAttribute("href", "/owner/approvals?lang=es-MX");
  expect(screen.getByRole("link", { name: /Replace the fixture valve/ })).toHaveAttribute("href", `/owner/approvals/${approvalId}?lang=es-MX`);
  expect(screen.getByRole("link", { name: "Preferencias de notificaciones" })).toHaveAttribute("href", "/owner/preferences?lang=es-MX");
});

it("labels unavailable statements and distributions without asserting the records are empty", async () => {
  getStatements.mockResolvedValue({ mode: "error", items: [], remittances: [], requestId: "statement-001" });
  await open("es-MX");

  const alert = screen.getByRole("alert");
  expect(alert).toHaveTextContent("El resumen del propietario no está disponible");
  expect(alert).toHaveTextContent("statement-001");
  expect(screen.getByText("Los estados de cuenta finalizados no están disponibles por el momento.")).toBeVisible();
  expect(screen.getByText("Las distribuciones registradas no están disponibles por el momento.")).toBeVisible();
  expect(screen.queryByText("No hay estados de cuenta finalizados")).not.toBeInTheDocument();
  expect(screen.queryByText("No hay distribuciones registradas")).not.toBeInTheDocument();
  expect(screen.getByText("No hay solicitudes por aprobar")).toBeVisible();
});

it("keeps the disconnected sample labeled as a read-only preview", async () => {
  getStatements.mockResolvedValue({ mode: "setup", items: [statement], remittances: [] });
  await open("es-MX");

  expect(screen.getByRole("alert")).toHaveTextContent("Vista previa del portal de propietarios");
  expect(screen.getByRole("alert")).toHaveTextContent("solo lectura");
});

it.each([
  { lang: undefined },
  { lang: "es" },
  { lang: ["es-MX", "en-US"] },
])("uses English for locale value $lang", async ({ lang }) => {
  await open(lang);

  const heading = screen.getByRole("heading", { name: "Owner overview" });
  expect(heading.closest("[lang]")).toHaveAttribute("lang", "en-US");
  expect(screen.getByText("No finalized financial statement yet.")).toBeVisible();
});
