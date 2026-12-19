import { describe, expect, it } from "vitest";
import { createAndAssignWorkOrderSchema, createVendorSchema, ownerApprovalDecisionSchema, recordWorkOrderCostSchema, submitMaintenanceRequestSchema, transitionWorkOrderSchema, updateVendorSchema } from "./maintenance";

const valid = {
  tenancyId: "20000000-0000-4000-8000-000000000002",
  category: "plumbing",
  title: "Kitchen sink is leaking",
  description: "Water is dripping from the pipe beneath the kitchen sink.",
  priorityRequested: "medium" as const,
  accessPermission: "Call before entering.",
  preferredTimes: [{ start: "2026-07-24T13:00:00-04:00", end: "2026-07-24T16:00:00-04:00" }],
  evidenceDocumentIds: ["30000000-0000-4000-8000-000000000003"],
};

describe("maintenance request validation", () => {
  it("accepts the contracted resident request", () => {
    expect(submitMaintenanceRequestSchema.parse(valid)).toMatchObject({ category: "plumbing", priorityRequested: "medium" });
  });

  it("accepts an emergency, rejects unknown priorities and inverted visit windows", () => {
    expect(submitMaintenanceRequestSchema.safeParse({ ...valid, priorityRequested: "emergency" }).success).toBe(true);
    expect(submitMaintenanceRequestSchema.safeParse({ ...valid, priorityRequested: "critical" }).success).toBe(false);
    expect(submitMaintenanceRequestSchema.safeParse({ ...valid, preferredTimes: [{ start: valid.preferredTimes[0].end, end: valid.preferredTimes[0].start }] }).success).toBe(false);
  });

  it("limits evidence to five unique images", () => {
    expect(submitMaintenanceRequestSchema.safeParse({ ...valid, evidenceDocumentIds: Array(6).fill(valid.evidenceDocumentIds[0]) }).success).toBe(false);
    expect(submitMaintenanceRequestSchema.safeParse({ ...valid, evidenceDocumentIds: [valid.evidenceDocumentIds[0], valid.evidenceDocumentIds[0]] }).success).toBe(false);
  });
});

describe("vendor validation", () => {
  const validVendor = { organizationId: "10000000-0000-4000-8000-000000000001", displayName: "Ready Fix Plumbing", email: "dispatch@readyfix.example", phoneE164: "+14045551234" };

  it("accepts a well-formed vendor", () => {
    expect(createVendorSchema.parse(validVendor)).toMatchObject({ displayName: "Ready Fix Plumbing" });
  });

  it("rejects malformed phone numbers", () => {
    expect(createVendorSchema.safeParse({ ...validVendor, phoneE164: "404-555-1234" }).success).toBe(false);
  });

  it("accepts an update that clears the contact details", () => {
    // Explicit nulls, not omission: an update replaces the vendor's mutable fields wholesale, so
    // "no email" has to be sayable.
    expect(updateVendorSchema.parse({ ...validVendor, email: null, phoneE164: null, status: "inactive" }))
      .toMatchObject({ email: null, phoneE164: null, status: "inactive" });
  });

  it("rejects an update that omits the contact details", () => {
    // Omission would mean both "leave it alone" and "clear it", and the command cannot tell which.
    expect(updateVendorSchema.safeParse({ ...validVendor, email: undefined, phoneE164: undefined, status: "active" }).success).toBe(false);
  });

  it("rejects an unknown vendor status", () => {
    expect(updateVendorSchema.safeParse({ ...validVendor, status: "deleted" }).success).toBe(false);
  });
});

describe("work order validation", () => {
  const validWorkOrder = {
    organizationId: "10000000-0000-4000-8000-000000000001",
    maintenanceRequestId: "a0000000-0000-4000-8000-000000000001",
    vendorId: "b0000000-0000-4000-8000-000000000001",
    scope: "Diagnose and repair the kitchen sink leak.",
    estimatedCostMinor: 45000,
    currencyCode: "USD" as const,
    officialPriority: "high" as const,
  };

  it("accepts a well-formed assignment", () => {
    expect(createAndAssignWorkOrderSchema.parse(validWorkOrder)).toMatchObject({ scope: validWorkOrder.scope, ownerApprovalRequired: false });
  });

  it("requires a currency when an estimated cost is given", () => {
    expect(createAndAssignWorkOrderSchema.safeParse({ ...validWorkOrder, currencyCode: undefined }).success).toBe(false);
  });

  it("rejects an inverted visit window", () => {
    const window = { scheduledStart: "2026-07-27T15:00:00-04:00", scheduledEnd: "2026-07-27T13:00:00-04:00" };
    expect(createAndAssignWorkOrderSchema.safeParse({ ...validWorkOrder, ...window }).success).toBe(false);
  });

  it("requires a completion summary and reason on the matching transitions", () => {
    expect(transitionWorkOrderSchema.safeParse({ expectedVersion: 4, transition: "complete" }).success).toBe(false);
    expect(transitionWorkOrderSchema.safeParse({ expectedVersion: 4, transition: "complete", completionSummary: "Replaced the trap." }).success).toBe(true);
    expect(transitionWorkOrderSchema.safeParse({ expectedVersion: 4, transition: "cancel" }).success).toBe(false);
    expect(transitionWorkOrderSchema.safeParse({ expectedVersion: 4, transition: "cancel", reason: "No longer needed." }).success).toBe(true);
  });

  it("requires both ends of a schedule transition's visit window", () => {
    expect(transitionWorkOrderSchema.safeParse({ expectedVersion: 2, transition: "schedule", scheduledStart: "2026-07-27T13:00:00-04:00" }).success).toBe(false);
  });
});

describe("work order cost validation", () => {
  const validCost = { organizationId: "10000000-0000-4000-8000-000000000001", amountMinor: 32000, currencyCode: "USD" as const, memo: "Replaced trap and gasket." };

  it("accepts a well-formed cost with and without a memo", () => {
    expect(recordWorkOrderCostSchema.parse(validCost)).toMatchObject({ amountMinor: 32000, currencyCode: "USD" });
    expect(recordWorkOrderCostSchema.safeParse({ ...validCost, memo: undefined }).success).toBe(true);
  });

  it("rejects non-positive, fractional, or wrongly-typed amounts", () => {
    expect(recordWorkOrderCostSchema.safeParse({ ...validCost, amountMinor: 0 }).success).toBe(false);
    expect(recordWorkOrderCostSchema.safeParse({ ...validCost, amountMinor: -100 }).success).toBe(false);
    expect(recordWorkOrderCostSchema.safeParse({ ...validCost, amountMinor: 12.5 }).success).toBe(false);
  });

  it("rejects an unsupported currency and an over-long memo", () => {
    expect(recordWorkOrderCostSchema.safeParse({ ...validCost, currencyCode: "EUR" }).success).toBe(false);
    expect(recordWorkOrderCostSchema.safeParse({ ...validCost, memo: "x".repeat(241) }).success).toBe(false);
  });
});

describe("owner approval validation", () => {
  it("accepts approval without a comment and rejection with a reason", () => {
    expect(ownerApprovalDecisionSchema.safeParse({ decision: "approved", expectedVersion: 1 }).success).toBe(true);
    expect(ownerApprovalDecisionSchema.safeParse({ decision: "rejected", reason: "The estimate needs more detail.", expectedVersion: 1 }).success).toBe(true);
  });

  it("requires a rejection reason and positive expected version", () => {
    expect(ownerApprovalDecisionSchema.safeParse({ decision: "rejected", expectedVersion: 1 }).success).toBe(false);
    expect(ownerApprovalDecisionSchema.safeParse({ decision: "approved", expectedVersion: 0 }).success).toBe(false);
  });
});
