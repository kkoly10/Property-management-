import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import OwnerDetail from "./[ownerEntityId]/page";
import OwnerDirectory from "./page";

const mocks = vi.hoisted(() => ({ workspace: vi.fn(), target: vi.fn(), directory: vi.fn(), detail: vi.fn(), refresh: vi.fn(), redirect: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mocks.workspace }));
vi.mock("@/lib/data/ownership-setup", () => ({ getFirstPropertyOwnershipSetup: mocks.target }));
vi.mock("@/lib/data/owners", () => ({ getOperatorOwnerDirectory: mocks.directory, getOperatorOwnerDetail: mocks.detail }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: mocks.getUser } }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }), redirect: mocks.redirect, notFound: vi.fn() }));

const uuid = (value: number) => `c1000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
const organizationId = uuid(1), propertyId = uuid(2), ownerEntityId = uuid(3), cursor = uuid(4);
const query = { setupWorkspace: organizationId, setupProperty: propertyId, lang: "es-MX" };
const expectedScope = new URLSearchParams(query).toString();
const property = { propertyId, propertyName: "Guided property" };
const otherProperty = { propertyId: uuid(5), propertyName: "Other property" };
const owner = { ownerEntityId, displayName: "Fixture owner", entityType: "person", status: "active", propertyCount: 0 };
const detail = { mode: "ready", owner, interests: [], properties: [otherProperty] };
const fetchOperation = vi.fn();
const renderDirectory = (params = query) => OwnerDirectory({ searchParams: Promise.resolve(params) });
const renderDetail = (params = query) => OwnerDetail({ params: Promise.resolve({ ownerEntityId }), searchParams: Promise.resolve(params) });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", fetchOperation);
  mocks.workspace.mockResolvedValue(organizationId);
  mocks.getUser.mockResolvedValue({ data: { user: { id: uuid(10) } }, error: null });
  mocks.target.mockResolvedValue({ mode: "ready", target: { organizationId, ...property } });
  mocks.detail.mockResolvedValue(detail);
  mocks.directory.mockResolvedValue({ mode: "ready", owners: [owner, { ...owner, ownerEntityId: uuid(6),
    displayName: "Archived fixture owner", status: "archived" }], summary: { all: 2, active: 1, history: 1 }, nextId: cursor });
  mocks.redirect.mockImplementation((destination: string) => { throw new Error(`Redirected to ${destination}`); });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("preserves the exact guide in active owner links, filters, and pagination", async () => {
  render(await renderDirectory());
  expect(mocks.target).toHaveBeenCalledExactlyOnceWith(organizationId, propertyId);
  expect(screen.getByText("Set up property ownership")).toBeVisible();
  expect(screen.getByText(property.propertyName, { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Return to command center" })).toHaveAttribute("href", "/app?lang=es-MX");
  expect(screen.getByRole("link", { name: /^Fixture owner/ })).toHaveAttribute("href", `/app/owners/${ownerEntityId}?${expectedScope}`);
  expect(screen.getByRole("link", { name: "Add an owner" })).toHaveAttribute("href", "#add-owner");
  expect(screen.getByRole("link", { name: /^Archived fixture owner/ })).toHaveAttribute("href", `/app/owners/${uuid(6)}`);
  for (const [name, expected] of [["Active", { view: "active" }], ["Página siguiente", { view: "all", after: `all.${cursor}` }]] as const) {
    const href = screen.getByRole("link", { name }).getAttribute("href")!;
    expect(Object.fromEntries(new URL(href, "https://example.test").searchParams)).toEqual({ ...query, ...expected });
  }
  expect(fetchOperation).not.toHaveBeenCalled();
});

it("rechecks a stale workspace before reading any property or owner data", async () => {
  mocks.workspace.mockResolvedValue(uuid(7));
  await expect(renderDirectory()).rejects.toThrow("Redirected to /app?lang=es-MX");
  await expect(renderDetail()).rejects.toThrow("Redirected to /app?lang=es-MX");
  expect(mocks.target).not.toHaveBeenCalled();
  expect(mocks.directory).not.toHaveBeenCalled();
  expect(mocks.detail).not.toHaveBeenCalled();
});

it("confines recording to the exact guided property and shows its recorded holding after refresh", async () => {
  fetchOperation.mockResolvedValueOnce(Response.json({ ownershipInterestId: uuid(8) }, { status: 201 }));
  const { rerender } = render(await renderDetail());
  const picker = screen.getByLabelText("Property", { selector: "select" });
  expect(picker).toBeDisabled();
  expect(picker).toHaveValue(propertyId);
  expect(within(picker).getAllByRole("option")).toHaveLength(1);
  expect(screen.queryByText(otherProperty.propertyName)).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "All owners" })).toHaveAttribute("href", `/app/owners?${expectedScope}`);
  const submit = screen.getByRole("button", { name: "Add interest" });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Share (%)"), { target: { value: "61.25" } });
  expect(submit).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Effective from"), { target: { value: "2026-01-02" } });
  expect(fetchOperation).not.toHaveBeenCalled();
  fireEvent.click(submit);
  expect(await screen.findByText("Interest recorded", { exact: true })).toBeVisible();
  expect(fetchOperation).toHaveBeenCalledExactlyOnceWith("/api/v1/ownership-interests", expect.objectContaining({
    method: "POST", body: JSON.stringify({ organizationId, propertyId, ownerEntityId, ownershipFraction: 0.6125, effectiveFrom: "2026-01-02" }),
  }));
  expect(mocks.refresh).toHaveBeenCalledOnce();

  mocks.target.mockResolvedValue({ mode: "none" });
  mocks.detail.mockResolvedValue({ ...detail, interests: [{ ...property, ownershipInterestId: uuid(8),
    ownershipFraction: 0.6125, effectiveFrom: "2026-01-02", effectiveTo: null }] });
  rerender(await renderDetail());
  expect(screen.getByText("Property ownership recorded", { exact: true })).toBeVisible();
  expect(screen.getByText("61.25%")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add interest" })).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Return to command center" })).toHaveAttribute("href", "/app?lang=es-MX");
});

it("keeps an ineligible property from opening the ordinary property picker implicitly", async () => {
  mocks.target.mockResolvedValue({ mode: "none" });
  const { rerender } = render(await renderDirectory());
  expect(screen.queryByRole("button", { name: "Add owner" })).not.toBeInTheDocument();
  rerender(await renderDetail());
  expect(screen.getByText("Property ownership setup unavailable", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "Open owner directory" })).toHaveAttribute("href", "/app/owners?lang=es-MX");
  expect(screen.queryByRole("button", { name: "Add interest" })).not.toBeInTheDocument();
  expect(fetchOperation).not.toHaveBeenCalled();
});

it.each([uuid(9), "not-an-owner-id"])("continues after owner creation only when the response identifies an exact owner (%s)", async (created) => {
  fetchOperation.mockResolvedValueOnce(Response.json({ ownerEntityId: created }, { status: 201 }));
  render(await renderDirectory());
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Added fixture owner" } });
  expect(fetchOperation).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Add owner" }));
  expect(await screen.findByText(created === uuid(9) ? "Added fixture owner added" : "Owner result unconfirmed")).toBeVisible();
  const next = screen.queryByRole("link", { name: "Record this owner’s property share" });
  if (created === uuid(9)) expect(next).toHaveAttribute("href", `/app/owners/${created}?${expectedScope}`);
  else expect(next).not.toBeInTheDocument();
  expect(fetchOperation).toHaveBeenCalledExactlyOnceWith("/api/v1/owners", expect.objectContaining({
    method: "POST", body: JSON.stringify({ organizationId, displayName: "Added fixture owner", entityType: "person" }),
  }));
});
