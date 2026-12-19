import { describe, expect, it } from "vitest";
import { staffInitials } from "@/components/staff/staff-avatar";
import { createUploadGrantSchema } from "@/lib/validation/documents";
import { setDisplayNameSchema } from "@/lib/validation/staff-photos";
import { squareCrop } from "./photo-crop";

const ORG = "10000000-0000-4000-8000-000000000001";
const MEMBERSHIP = "20000000-0000-4000-8000-000000000001";
const photo = { organizationId: ORG, parent: { type: "organization_membership", id: MEMBERSHIP }, documentType: "staff_profile_photo",
  title: "Profile photo", originalFilename: "profile-photo.jpg", mimeType: "image/jpeg", sizeBytes: 90_000 };

describe("staff profile photos", () => {
  it("crops the centered square and never scales up", () => {
    expect(squareCrop(4032, 3024)).toEqual({ sx: 504, sy: 0, side: 3024, out: 512 });
    expect(squareCrop(300, 400)).toEqual({ sx: 0, sy: 50, side: 300, out: 300 });
  });

  it("accepts only a small PNG or JPEG profile photo on your own staff profile", () => {
    expect(createUploadGrantSchema.safeParse(photo).success).toBe(true);
    expect(createUploadGrantSchema.safeParse({ ...photo, mimeType: "application/pdf" }).success).toBe(false);
    expect(createUploadGrantSchema.safeParse({ ...photo, sizeBytes: 3 * 1024 * 1024 }).success).toBe(false);
    expect(createUploadGrantSchema.safeParse({ ...photo, documentType: "general" }).success).toBe(false);
    expect(createUploadGrantSchema.safeParse({ ...photo, parent: { type: "property", id: MEMBERSHIP } }).success).toBe(false);
  });

  it("draws initials from a name and never from an email address", () => {
    expect(staffInitials("Marcus Delgado Tran")).toBe("MT");
    expect(staffInitials("Marcus T.")).toBe("MT");
    expect(staffInitials("Ana")).toBe("A");
    expect(staffInitials("sam@example.test")).toBe("");
    expect(staffInitials(null)).toBe("");
  });

  it("tidies a name and refuses an email address or an empty one", () => {
    expect(setDisplayNameSchema.parse({ displayName: "  Marcus   Delgado " }).displayName).toBe("Marcus Delgado");
    expect(setDisplayNameSchema.safeParse({ displayName: "sam@example.test" }).success).toBe(false);
    expect(setDisplayNameSchema.safeParse({ displayName: "   " }).success).toBe(false);
    expect(setDisplayNameSchema.safeParse({ displayName: "x".repeat(81) }).success).toBe(false);
  });
});
