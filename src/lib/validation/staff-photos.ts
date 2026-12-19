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
