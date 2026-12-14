import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { OwnerApprovalItem } from "@/lib/data/owner-approvals";
import OwnerApprovalsPage from "./page";
import OwnerApprovalDetailPage from "./[approvalId]/page";

const { workspace, detail } = vi.hoisted(() => ({ workspace: vi.fn(), detail: vi.fn() }));
vi.mock("@/lib/data/owner-approvals", () => ({
  getOwnerApprovalWorkspace: workspace,
  getOwnerApprovalDetail: detail,
}));
vi.mock("@/components/owner/owner-shell", () => ({
  OwnerShell: ({ children, chromeLocale }: { children: ReactNode; chromeLocale?: AuthEntryLocale }) => (
    <main lang={chromeLocale}>{children}</main>
  ),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => { throw new Error("request not found"); },
}));

const approvalId = "d0000000-0000-4000-8000-000000000001";
const afterId = "d0000000-0000-4000-8000-000000000002";
const row: OwnerApprovalItem = {
  approvalRequestId: approvalId, ownerEntityId: "d1000000-0000-4000-8000-000000000001",
  ownerName: "Maple Court Holdings", workOrderId: "d2000000-0000-4000-8000-000000000001",
  propertyName: "Maple Court", workOrderReference: "WO-EXAMPLE", workOrderStatus: "assigned",
  scope: "Replace the valve.", unitCode: "302", amountMinor: 125095, currencyCode: "CAD", evidenceCount: 2,
  approvalType: "work_order_estimate", status: "rejected", reason: "Use the other valve.",
  requestedAt: "2026-12-10T11:15:00Z", decidedAt: "2026-12-11T13:15:00Z", version: 4,
};

beforeEach(() => {
  vi.resetAllMocks();
  workspace.mockResolvedValue({ mode: "ready", summary: { pending: 1, history: 2 }, items: [row], nextId: approvalId });
  detail.mockResolvedValue({ mode: "ready", item: row });
});
afterEach(cleanup);

async function openInbox(query: Record<string, string | string[] | undefined>) {
  return render(await OwnerApprovalsPage({ searchParams: Promise.resolve(query) }));
}

async function openDetail(query: { lang?: string | string[]; view?: string }) {
  return render(await OwnerApprovalDetailPage({
    params: Promise.resolve({ approvalId }),
    searchParams: Promise.resolve(query),
  }));
}

it("localizes the same authorized history rows, totals and exact scoped cursor", async () => {
  const { container } = await openInbox({ view: "history", after: `history.${afterId}`, lang: "es-MX" });

  expect(screen.getByRole("main")).toHaveAttribute("lang", "es-MX");
  expect(screen.getByRole("heading", { name: "Aprobaciones" })).toBeVisible();
  expect(screen.getByText("1 aprobación pendiente")).toBeVisible();
  expect(screen.getByRole("link", { name: "Historial" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Pendientes" })).toHaveAttribute("href", "/owner/approvals?view=pending&lang=es-MX");
  expect(screen.getByRole("link", { name: "Primera página" })).toHaveAttribute("href", "/owner/approvals?view=history&lang=es-MX");
  expect(screen.getByRole("link", { name: "Página siguiente" }))
    .toHaveAttribute("href", `/owner/approvals?view=history&lang=es-MX&after=history.${approvalId}`);
  const exact = screen.getByRole("link", { name: /Replace the valve/ });
  expect(exact).toHaveAttribute("href", `/owner/approvals/${approvalId}?view=history&lang=es-MX`);
  expect(exact).toHaveTextContent("Unidad 302");
  expect(exact).toHaveTextContent("Rechazada");
  expect(container.querySelector("[data-financial-value]")?.textContent)
    .toBe(new Intl.NumberFormat("es-MX", { style: "currency", currency: "CAD" }).format(1250.95));
  expect(workspace).toHaveBeenCalledExactlyOnceWith("history", afterId);
});

it("returns to the same Spanish view on a failed history page without inventing totals", async () => {
  workspace.mockResolvedValueOnce({ mode: "error", items: [], requestId: "request-example", nextId: null });
  await openInbox({ view: "history", after: `history.${afterId}`, lang: "es-MX" });

  expect(screen.getByRole("alert")).toHaveTextContent("Referencia de la solicitud request-example.");
  expect(screen.getByRole("link", { name: "primera página" })).toHaveAttribute("href", "/owner/approvals?view=history&lang=es-MX");
  expect(screen.queryByText(/\d aprobaciones pendientes/)).not.toBeInTheDocument();
  expect(workspace).toHaveBeenCalledExactlyOnceWith("history", afterId);
});

it("shows immutable earlier decisions in Spanish without a decision control or changed reason", async () => {
  const { container } = await openDetail({ view: "history", lang: "es-MX" });

  expect(screen.getByRole("heading", { name: "Decisión sobre la orden de trabajo" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "Historial de la solicitud" })).toBeVisible();
  expect(screen.getByText("Decisión registrada · Rechazada")).toBeVisible();
  expect(screen.getByText(row.scope)).toBeVisible();
  expect(screen.getByText(row.reason!)).toBeVisible();
  expect(container.querySelector(`time[datetime="${row.decidedAt}"]`)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Aprobar" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Aprobaciones" })).toHaveAttribute("href", "/owner/approvals?view=history&lang=es-MX");
  expect(detail).toHaveBeenCalledExactlyOnceWith(approvalId);
});

it("does not render another owner's approval in Spanish", async () => {
  detail.mockResolvedValueOnce({ mode: "ready" });
  await expect(openDetail({ lang: "es-MX" })).rejects.toThrow("request not found");
  expect(detail).toHaveBeenCalledExactlyOnceWith(approvalId);
});

it("keeps the authorized pending detail visible when independent session verification fails", async () => {
  detail.mockResolvedValueOnce({ mode: "ready", item: { ...row, status: "pending" }, actorId: null });
  await openDetail({ lang: "es-MX" });

  expect(screen.getByText(row.scope)).toBeVisible();
  expect(screen.getByText("Vuelve a iniciar sesión y abre esta solicitud para registrar una decisión.")).toBeVisible();
  expect(screen.getByRole("button", { name: "Aprobar" })).toBeDisabled();
});

it("preserves English links when the locale is absent or repeated", async () => {
  await openInbox({ view: "history", after: `history.${afterId}`, lang: ["es-MX", "es-MX"] });

  expect(screen.getByRole("heading", { name: "Approvals" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Replace the valve/ })).toHaveAttribute("href", `/owner/approvals/${approvalId}`);
  expect(screen.getByRole("link", { name: "History" })).toHaveAttribute("href", "/owner/approvals?view=history");
  expect(workspace).toHaveBeenCalledExactlyOnceWith("history", afterId);
});

it.each([{ after: `pending.${afterId}` }, { after: [`history.${afterId}`, `history.${approvalId}`] }, { after: "" }])(
  "offers the same localized first page for a malformed history cursor $after without a read", async ({ after }) => {
    await openInbox({ view: "history", after, lang: "es-MX" });

    expect(screen.getByRole("alert")).toHaveTextContent("Esta página de aprobaciones no está disponible");
    expect(screen.getByRole("link", { name: "Volver a la primera página" }))
      .toHaveAttribute("href", "/owner/approvals?view=history&lang=es-MX");
    expect(screen.queryByRole("list", { name: "Aprobaciones del propietario" })).not.toBeInTheDocument();
    expect(screen.queryByText(/\d aprobaciones pendientes/)).not.toBeInTheDocument();
    expect(workspace).not.toHaveBeenCalled();
  },
);

it("offers the same Pending first page when the RPC rejects a once valid anchor", async () => {
  workspace.mockResolvedValueOnce({
    mode: "error", items: [], summary: { pending: 0, history: 0 }, nextId: null, invalidCursor: true,
  });
  await openInbox({ after: `pending.${afterId}` });

  expect(screen.getByRole("alert")).toHaveTextContent("Approval page unavailable");
  expect(screen.getByRole("link", { name: "Return to the first page" })).toHaveAttribute("href", "/owner/approvals?view=pending");
  expect(screen.queryByText("No pending approvals")).not.toBeInTheDocument();
  expect(workspace).toHaveBeenCalledExactlyOnceWith("pending", afterId);
});
