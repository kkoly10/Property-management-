import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ImportsPage from "./page";

const { rpc, activeOrganization } = vi.hoisted(() => ({ rpc: vi.fn(), activeOrganization: vi.fn() }));
vi.mock("@/lib/supabase/config", () => ({ getPublicSupabaseConfig: () => ({}) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: activeOrganization }));

const workspaceId = "a0000000-0000-4000-8000-000000000001";
const jobId = "a0000000-0000-4000-8000-000000000002";
const nextId = "a0000000-0000-4000-8000-000000000003";
const ready = {
  summary: { total: 1201, completed: 301, attention: 600 },
  items: [{ id: jobId, status: "completed", sourceTitle: "Exact older portfolio", totals: { rows: 4, creates: 3, errors: 1 } }],
  nextId, invalidCursor: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  activeOrganization.mockResolvedValue(workspaceId);
  rpc.mockResolvedValue({ data: ready, error: null });
});
afterEach(cleanup);

it("shows workspace-wide totals, page links and the exact job despite a one-row page", async () => {
  render(await ImportsPage({ searchParams: Promise.resolve({ view: "completed" }) }));
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operator_import_job_page", {
    p_organization_id: workspaceId, p_view: "completed", p_after_id: null, p_limit: 25,
  });
  expect(screen.getByRole("link", { name: "All (1201)" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Completed (301)" })).toHaveAttribute("aria-current", "page");
  expect(screen.getByRole("link", { name: "Needs attention (600)" })).toBeVisible();
  expect(screen.getByRole("link", { name: /Exact older portfolio/ })).toHaveAttribute("href", `/app/imports/${jobId}`);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `/app/imports?view=completed&after=completed.${nextId}`);
});

it("keeps Spanish while explicitly choosing an exact import or browsing another page", async () => {
  render(await ImportsPage({ searchParams: Promise.resolve({ lang: "es-MX" }) }));
  expect(screen.getByRole("link", { name: /Exact older portfolio/ })).toHaveAttribute("href", `/app/imports/${jobId}?lang=es-MX`);
  expect(screen.getByRole("link", { name: "Completed (301)" })).toHaveAttribute("href", "/app/imports?view=completed&lang=es-MX");
  expect(screen.getByRole("link", { name: "Página siguiente" })).toHaveAttribute("href", `/app/imports?view=all&lang=es-MX&after=all.${nextId}`);
});

it("keeps the current view and lets the operator restart from a stale cursor", async () => {
  rpc.mockResolvedValue({ data: { ...ready, items: [], nextId: null, invalidCursor: true }, error: null });
  render(await ImportsPage({ searchParams: Promise.resolve({ view: "attention", after: `attention.${nextId}` }) }));
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operator_import_job_page", {
    p_organization_id: workspaceId, p_view: "attention", p_after_id: nextId, p_limit: 25,
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Import page unavailable");
  expect(screen.getByRole("link", { name: "Return to the first page" })).toHaveAttribute("href", "/app/imports?view=attention");
  expect(screen.queryByText("No imports yet")).not.toBeInTheDocument();
});

it("does not silently display the first page for a cursor from a different status view", async () => {
  render(await ImportsPage({ searchParams: Promise.resolve({ view: "attention", after: `all.${nextId}` }) }));
  expect(rpc).toHaveBeenCalledExactlyOnceWith("get_operator_import_job_page", {
    p_organization_id: workspaceId, p_view: "attention", p_after_id: null, p_limit: 25,
  });
  expect(screen.getByRole("alert")).toHaveTextContent("Import page unavailable");
  expect(screen.queryByRole("link", { name: /Exact older portfolio/ })).not.toBeInTheDocument();
});

it("preserves a title fallback and zero missing counts for historical jobs", async () => {
  rpc.mockResolvedValue({ data: { ...ready, items: [{ id: jobId, status: "mapping", sourceTitle: null,
    totals: { rows: null, creates: null, errors: null } }] }, error: null });
  render(await ImportsPage({ searchParams: Promise.resolve({}) }));
  expect(screen.getByRole("link", { name: /Portfolio source.*0 rows · 0 creates · 0 errors/ })).toHaveAttribute("href", `/app/imports/${jobId}`);
});

it("distinguishes unavailable workspace access from an empty import register", async () => {
  activeOrganization.mockResolvedValue(null);
  render(await ImportsPage({ searchParams: Promise.resolve({}) }));
  expect(rpc).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent("Select a workspace to view its imports");
  expect(screen.queryByRole("navigation", { name: "Queue filters" })).not.toBeInTheDocument();
  expect(screen.queryByText("No imports yet")).not.toBeInTheDocument();
});
