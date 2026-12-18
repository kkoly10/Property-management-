import { describe, expect, it } from "vitest";
import { firstIssue, idempotencyKeySchema, propertyDetailsSchema, residentContactSchema, unitLabelSchema } from "./record-edits";

const organizationId = "20000000-0000-4000-8000-000000000002";

describe("residentContactSchema", () => {
  it("trims names and normalizes a North American phone number", () => {
    expect(residentContactSchema.parse({ organizationId, firstName: " Ana ", lastName: "Diaz", email: "ana@example.com",
      phone: "(202) 555-0142", expectedVersion: 3 }))
      .toEqual({ organizationId, firstName: "Ana", lastName: "Diaz", email: "ana@example.com", phone: "+12025550142", expectedVersion: 3 });
  });

  it("allows clearing the email and phone", () => {
    expect(residentContactSchema.parse({ organizationId, firstName: "Ana", lastName: "Diaz", email: "", phone: "", expectedVersion: 1 }))
      .toMatchObject({ email: "", phone: "" });
  });

  it.each([
    [{ firstName: "" }, "Enter a first name."],
    [{ email: "not-an-email" }, "Enter a valid email address."],
    [{ phone: "555-0100" }, "Enter a 10-digit US/Canada number or an international number with +country code."],
  ])("rejects %o", (patch, message) => {
    const parsed = residentContactSchema.safeParse({ organizationId, firstName: "Ana", lastName: "Diaz", email: "", phone: "",
      expectedVersion: 1, ...patch });
    expect(parsed.success).toBe(false);
    if (!parsed.success) expect(firstIssue(parsed.error, "fallback")).toBe(message);
  });

  it("requires the version the edit was made against and refuses unknown fields", () => {
    expect(residentContactSchema.safeParse({ organizationId, firstName: "Ana", lastName: "Diaz" }).success).toBe(false);
    expect(residentContactSchema.safeParse({ organizationId, firstName: "Ana", lastName: "Diaz", expectedVersion: 0 }).success).toBe(false);
    expect(residentContactSchema.safeParse({ organizationId, firstName: "Ana", lastName: "Diaz", expectedVersion: 1, personId: "x" }).success).toBe(false);
  });
});

describe("propertyDetailsSchema", () => {
  it("accepts a renamed property with optional address parts left blank", () => {
    expect(propertyDetailsSchema.parse({ organizationId, name: " Maple Court ", addressLine1: "100 Maple St", expectedVersion: 2 }))
      .toEqual({ organizationId, name: "Maple Court", addressLine1: "100 Maple St", addressLine2: "", locality: "", subdivisionCode: "",
        postalCode: "", expectedVersion: 2 });
  });

  it("requires a name and street address", () => {
    expect(propertyDetailsSchema.safeParse({ organizationId, name: " ", addressLine1: "1 Road", expectedVersion: 1 }).success).toBe(false);
    expect(propertyDetailsSchema.safeParse({ organizationId, name: "Maple", addressLine1: "", expectedVersion: 1 }).success).toBe(false);
  });
});

describe("unitLabelSchema", () => {
  it("trims the label and bounds its length", () => {
    expect(unitLabelSchema.parse({ organizationId, unitCode: " 2B ", expectedVersion: 1 }).unitCode).toBe("2B");
    expect(unitLabelSchema.safeParse({ organizationId, unitCode: "x".repeat(81), expectedVersion: 1 }).success).toBe(false);
  });
});

describe("idempotencyKeySchema", () => {
  it("matches the command's 8 to 200 character bound", () => {
    expect(idempotencyKeySchema.safeParse("short").success).toBe(false);
    expect(idempotencyKeySchema.safeParse(crypto.randomUUID()).success).toBe(true);
    expect(idempotencyKeySchema.safeParse("k".repeat(201)).success).toBe(false);
  });
});
