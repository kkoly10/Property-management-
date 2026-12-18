import { describe, expect, it } from "vitest";
import { navigationFor } from "./primary-navigation";

const hrefs = (roleCode?: string) => navigationFor("property_manager", roleCode).groups.flatMap((group) => group.items.map((item) => item.href));

describe("the operator menu by role", () => {
  it("gives a technician one destination: their own jobs", () => {
    const navigation = navigationFor("property_manager", "maintenance_technician");
    expect(navigation.overview).toMatchObject({ label: "My work", href: "/app/maintenance" });
    expect(navigation.groups).toEqual([]);
    // The role decides this, not the kind of workspace the technician was invited into.
    expect(navigationFor("self_managing", "maintenance_technician").groups).toEqual([]);
  });

  it("offers a coordinator the repair pages and none of the money pages", () => {
    const offered = hrefs("maintenance_coordinator");
    expect(offered).toEqual(expect.arrayContaining(["/app/maintenance", "/app/vendors", "/app/owner-approvals", "/app/properties", "/app/residents"]));
    for (const hidden of ["/app/payments", "/app/owners", "/app/owner-statements", "/app/rent-roll", "/app/leases", "/app/imports"]) {
      expect(offered).not.toContain(hidden);
    }
  });

  it("offers a leasing agent leases and residents but not repairs or money", () => {
    const offered = hrefs("leasing_agent");
    expect(offered).toEqual(expect.arrayContaining(["/app/leases", "/app/agreements", "/app/residents", "/app/documents"]));
    for (const hidden of ["/app/maintenance", "/app/vendors", "/app/payments", "/app/rent-roll", "/app/imports"]) {
      expect(offered).not.toContain(hidden);
    }
  });

  it("offers an accountant the money pages and not the repair queue", () => {
    const offered = hrefs("accountant");
    expect(offered).toEqual(expect.arrayContaining(["/app/payments", "/app/owners", "/app/owner-statements", "/app/rent-roll", "/app/owner-approvals"]));
    expect(offered).not.toContain("/app/maintenance");
  });

  it("leaves the full menu for an owner, an administrator, and a role it has not heard of", () => {
    const everything = hrefs();
    expect(everything).toHaveLength(16);
    expect(hrefs("org_owner")).toEqual(everything);
    expect(hrefs("org_admin")).toEqual(everything);
    expect(hrefs("a_role_added_later")).toEqual(everything);
  });

  it("keeps the short landlord menu for a self-managing owner", () => {
    const navigation = navigationFor("self_managing", "org_owner");
    expect(navigation.overview.label).toBe("Home");
    expect(navigation.groups).toHaveLength(1);
  });

  it("adds the portfolio tools once a landlord has more than one rental", () => {
    const navigation = navigationFor("self_managing", "org_owner", { portfolio: true });
    expect(navigation.groups.map((group) => group.label)).toEqual(["Your rental", "Your portfolio"]);
    expect(navigation.groups[1].items.map((item) => item.label)).toEqual(["Rent roll", "Lease signing", "Vendors", "Announcements"]);
    // Still trimmed to what the person's role can open.
    expect(navigationFor("self_managing", "leasing_agent", { portfolio: true }).groups[1].items.map((item) => item.label))
      .toEqual(["Lease signing", "Announcements"]);
  });
});
