/**
 * One line on what each staff role is for, shown where a role is chosen. The names alone do not say
 * that a coordinator dispatches repairs while a technician only does the ones assigned to them, and
 * that difference decides which role an invitation should carry.
 */
export const roleLabels: Record<string, string> = {
  org_owner: "Organization owner",
  org_admin: "Organization administrator",
  property_manager: "Property manager",
  leasing_agent: "Leasing agent",
  accountant: "Accountant",
  maintenance_coordinator: "Maintenance coordinator",
  maintenance_technician: "Maintenance technician",
  read_only_auditor: "Read-only auditor",
};

export const roleSummaries: Record<string, string> = {
  org_owner: "Full access to everything in this workspace.",
  org_admin: "Runs the workspace: the team, properties, leases, money and maintenance.",
  property_manager: "Day-to-day operations: properties, leases, residents and maintenance. Can see money, not change it.",
  leasing_agent: "Leases, residents and documents at the properties you choose.",
  accountant: "Payments, owner statements and the books. Can see leases and residents.",
  maintenance_coordinator: "Dispatches repairs at the properties you choose: assigns requests, picks vendors, records costs.",
  maintenance_technician: "Does the repairs assigned to them at the properties you choose: books the visit, finishes it with photos. No vendors, costs or other sections.",
  read_only_auditor: "Can see everything and change nothing.",
};
