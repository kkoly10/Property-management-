import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pageOutsideRole, RoleAreaGate } from "./role-area-gate";

const path = vi.hoisted(() => ({ current: "/app" }));
vi.mock("next/navigation", () => ({ usePathname: () => path.current }));

afterEach(cleanup);

describe("pageOutsideRole", () => {
  it("holds a technician to their jobs and search", () => {
    for (const allowed of ["/app", "/app/maintenance", "/app/maintenance/abc/work-orders", "/app/search"]) {
      expect(pageOutsideRole(allowed, "maintenance_technician")).toBeNull();
    }
    expect(pageOutsideRole("/app/payments", "maintenance_technician")).toEqual({
      page: "Payments", home: { href: "/app/maintenance", label: "Go to My work" },
    });
    expect(pageOutsideRole("/app/vendors/123", "maintenance_technician")?.page).toBe("Vendors");
    expect(pageOutsideRole("/app/tenancies/123", "maintenance_technician")?.page).toBe("This page");
    // "/app/maintenance-x" is not inside "/app/maintenance".
    expect(pageOutsideRole("/app/maintenance-x", "maintenance_technician")).not.toBeNull();
  });

  it("follows the menu for every other role", () => {
    expect(pageOutsideRole("/app/payments", "maintenance_coordinator")?.page).toBe("Payments");
    expect(pageOutsideRole("/app/vendors", "maintenance_coordinator")).toBeNull();
    expect(pageOutsideRole("/app/vendors", "leasing_agent")?.page).toBe("Vendors");
    expect(pageOutsideRole("/app/agreements", "accountant")).toBeNull();
    expect(pageOutsideRole("/app/rent-roll", "property_manager")).toBeNull();
    expect(pageOutsideRole("/app/owner-statements", "leasing_agent")?.page).toBe("Owner statements");
    // Pages outside the menu answer for themselves.
    expect(pageOutsideRole("/app/tenancies/123", "leasing_agent")).toBeNull();
  });

  it("never stops an owner, an admin, or someone whose role is unknown", () => {
    for (const role of ["org_owner", "org_admin", undefined, "future_role"]) {
      expect(pageOutsideRole("/app/payments", role)).toBeNull();
    }
  });
});

it("shows the page or a plain notice in its place", () => {
  path.current = "/app/payments";
  const { rerender } = render(<RoleAreaGate roleCode="maintenance_technician"><p>Payments content</p></RoleAreaGate>);
  expect(screen.queryByText("Payments content")).not.toBeInTheDocument();
  expect(screen.getByText("Payments isn't part of your role")).toBeVisible();
  expect(screen.getByText(/Your role in this workspace is Maintenance technician/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Go to My work" })).toHaveAttribute("href", "/app/maintenance");

  path.current = "/app/maintenance";
  rerender(<RoleAreaGate roleCode="maintenance_technician"><p>Payments content</p></RoleAreaGate>);
  expect(screen.getByText("Payments content")).toBeVisible();
});
