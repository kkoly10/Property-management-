import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OwnerDistributionsPage from "./page";

const { config, rpc } = vi.hoisted(() => ({ config: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: config }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/owner/distributions" }));

const id = (number: number) => `99000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const statementId = id(100);
const receipts = Array.from({ length: 25 }, (_, offset) => ({
  remittanceId: id(offset + 1), publicReference: `REM-${String(offset + 1).padStart(3, "0")}`,
  propertyName: "Synthetic property", amountMinor: 12525, currencyCode: "CAD",
  statementSnapshotId: offset === 0 ? null : statementId, paidOn: "2026-10-06", recordedAt: "2026-10-07T11:22:00Z",
  externalReference: offset === 0 ? "External receipt reference" : null, evidenceDocumentId: id(101),
})).toReversed();
const pageSize = 20;
const path = "/owner/distributions";

function request(after?: string | string[], lang?: string | string[]) {
  return OwnerDistributionsPage({ searchParams: Promise.resolve({ after, lang }) });
}

beforeEach(() => {
  config.mockReset().mockReturnValue({});
  rpc.mockReset().mockResolvedValue({ data: { items: receipts.slice(0, pageSize), nextId: id(6) }, error: null });
});
afterEach(cleanup);

it("opens later externally paid receipts and only their exact original statement links", async () => {
  const page = render(await request());
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_owner_portal_remittance_history", { p_after_remittance_id: null, p_limit: 20 });
  const list = within(screen.getByRole("list", { name: "Recorded distributions" }));
  expect(list.getAllByRole("listitem")).toHaveLength(20);
  expect(list.queryByText("Receipt REM-001")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}?view=owner-distributions&after=owner-distributions.${id(6)}`);
  page.unmount();

  rpc.mockResolvedValueOnce({ data: { items: receipts.slice(pageSize), nextId: null }, error: null });
  render(await request(`owner-distributions.${id(6)}`));
  expect(rpc).toHaveBeenLastCalledWith("get_owner_portal_remittance_history", { p_after_remittance_id: id(6), p_limit: 20 });
  const older = within(screen.getByRole("list", { name: "Recorded distributions" }));
  expect(older.getAllByRole("listitem")).toHaveLength(5);
  expect(older.getAllByRole("link", { name: "View linked statement" }).map((link) => link.getAttribute("href")))
    .toEqual(Array(4).fill(`/owner/statements/${statementId}`));
  const unlinked = within(older.getAllByRole("listitem").at(-1)!);
  expect(unlinked.getByText("Receipt REM-001")).toBeVisible();
  expect(unlinked.getByText("External reference External receipt reference")).toBeVisible();
  expect(unlinked.getByText("No linked statement")).toBeVisible();
  expect(unlinked.getByText("Oct 6, 2026")).toHaveAttribute("datetime", "2026-10-06");
  expect(unlinked.getByText("CA$125.25")).toBeVisible();
  expect(unlinked.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "First page" })).toHaveAttribute("href", `${path}?view=owner-distributions`);
  expect(screen.queryByRole("link", { name: "Next page" })).not.toBeInTheDocument();
});

it("rejects view-mismatched cursors before the read and offers a clear reset", async () => {
  render(await request(`owner-statements.${id(6)}`));
  expect(rpc).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Start from the first page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("list", { name: "Recorded distributions" })).not.toBeInTheDocument();
});

it("handles a syntactically valid cursor the viewer can no longer access", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "INVALID_OWNER_PORTAL_REMITTANCE_CURSOR" } });
  render(await request(`owner-distributions.${id(6)}`));
  expect(screen.getByText("Distribution page unavailable")).toBeVisible();
  expect(screen.getByRole("link", { name: "Start from the first page" })).toHaveAttribute("href", path);
  expect(screen.queryByRole("list", { name: "Recorded distributions" })).not.toBeInTheDocument();
});

it("keeps preview records out of configured failures", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: { code: "42501" } });
  const configured = render(await request());
  expect(screen.getByText("Distribution history unavailable")).toBeVisible();
  expect(screen.queryByRole("list", { name: "Recorded distributions" })).not.toBeInTheDocument();
  configured.unmount();

  config.mockReturnValue(null);
  render(await request());
  expect(screen.getByText("Distribution preview")).toBeVisible();
  expect(screen.getByText("REM-EXAMPLE00001")).toBeVisible();
  expect(screen.getByRole("link", { name: "View linked statement" })).toHaveAttribute("href", "/owner/statements/e0000000-0000-4000-8000-000000000001");
});

it("keeps Spanish on the exact statement links and continues to show an older unlinked CAD receipt", async () => {
  const first = render(await request(undefined, "es-MX"));
  expect(screen.getByRole("heading", { name: "Historial de distribuciones" }).closest("[lang]")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("link", { name: "Página siguiente" })).toHaveAttribute("href", `${path}?view=owner-distributions&lang=es-MX&after=owner-distributions.${id(6)}`);
  first.unmount();

  rpc.mockResolvedValueOnce({ data: { items: receipts.slice(pageSize), nextId: null }, error: null });
  render(await request(`owner-distributions.${id(6)}`, "es-MX"));
  expect(rpc).toHaveBeenLastCalledWith("get_owner_portal_remittance_history", { p_after_remittance_id: id(6), p_limit: 20 });
  const list = within(screen.getByRole("list", { name: "Distribuciones registradas" }));
  expect(list.getAllByRole("link", { name: "Ver estado de cuenta vinculado" }).map((link) => link.getAttribute("href")))
    .toEqual(Array(4).fill(`/owner/statements/${statementId}?lang=es-MX`));
  const unlinked = within(list.getAllByRole("listitem").at(-1)!);
  expect(unlinked.getByText("Recibo REM-001")).toBeVisible();
  expect(unlinked.getByText("Referencia externa External receipt reference")).toBeVisible();
  expect(unlinked.getByText("Sin estado de cuenta vinculado")).toBeVisible();
  const date = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeZone: "UTC" }).format(new Date("2026-10-06T00:00:00Z"));
  expect(unlinked.getByText(date)).toHaveAttribute("datetime", "2026-10-06");
  expect(unlinked.getByText("Importe · CAD")).toBeVisible();
  const amount = new Intl.NumberFormat("es-MX", { style: "currency", currency: "CAD" }).format(125.25).replace(/\s/g, " ");
  expect(unlinked.getByText(amount)).toBeVisible();
  expect(unlinked.queryByRole("link")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Primera página" })).toHaveAttribute("href", `${path}?view=owner-distributions&lang=es-MX`);
});

it("keeps the localized reset URL when a historical cursor is invalid or unresolved", async () => {
  const invalid = render(await request(`owner-statements.${id(6)}`, "es-MX"));
  expect(rpc).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Volver a la primera página" })).toHaveAttribute("href", `${path}?lang=es-MX`);
  invalid.unmount();

  rpc.mockResolvedValueOnce({ data: null, error: { code: "22023", message: "INVALID_OWNER_PORTAL_REMITTANCE_CURSOR" } });
  render(await request(`owner-distributions.${id(6)}`, "es-MX"));
  expect(screen.getByText("Esta página de distribuciones no está disponible")).toBeVisible();
  expect(screen.getByRole("link", { name: "Volver a la primera página" })).toHaveAttribute("href", `${path}?lang=es-MX`);
  expect(screen.queryByRole("list", { name: "Distribuciones registradas" })).not.toBeInTheDocument();
});
