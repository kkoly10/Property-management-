import { z } from "zod";

export const setStaffPhotoSchema = z.object({
  organizationId: z.uuid(),
  documentId: z.uuid().nullable(),
});

export const staffPhotoReceiptSchema = z.object({
  membershipId: z.uuid(),
  documentId: z.uuid().nullable(),
  uploadStatus: z.string().nullable(),
});

export const staffPhotoUploadStatuses = ["quarantined", "scanning", "clean", "rejected", "deleted"] as const;
export type StaffPhotoUploadStatus = (typeof staffPhotoUploadStatuses)[number];

export const staffPhotosSchema = z.object({
  membershipId: z.uuid(),
  photoDocumentId: z.uuid().nullable(),
  photoUploadStatus: z.enum(staffPhotoUploadStatuses).nullable(),
  publicName: z.string().nullable(),
  membersWithPhoto: z.array(z.uuid()),
});
export type StaffPhotos = z.infer<typeof staffPhotosSchema>;

/** The name on your own account. The database applies the same rules; these give an answer before the round trip. */
export const setDisplayNameSchema = z.object({
  displayName: z.string()
    .transform((value) => value.trim().replace(/\s+/g, " "))
    .pipe(z.string()
      .min(1, "Enter your name.")
      .max(80, "Use 80 characters or fewer.")
      .refine((value) => !value.includes("@"), "Enter your name, not an email address.")
      .refine((value) => !/\p{Cc}/u.test(value), "Remove the special characters from your name.")),
});
export type SetDisplayNameInput = z.infer<typeof setDisplayNameSchema>;
