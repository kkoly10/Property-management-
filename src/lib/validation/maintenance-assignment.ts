import { z } from "zod";

/** Hand a maintenance request to one staff member who can manage maintenance at its property. */
export const maintenanceAssignmentSchema = z.object({
  organizationId: z.uuid({ message: "Choose a workspace." }),
  assigneeMembershipId: z.uuid({ message: "Choose who should handle this request." }),
  expectedVersion: z.number().int().positive({ message: "Refresh the request and try again." }),
});
export type MaintenanceAssignmentInput = z.infer<typeof maintenanceAssignmentSchema>;

export const maintenanceAssignmentReceiptSchema = z.object({
  maintenanceRequestId: z.uuid(),
  assigneeMembershipId: z.uuid(),
  version: z.number().int().positive(),
  changed: z.boolean(),
});

export const maintenanceAssigneesSchema = z.object({
  maintenanceRequestId: z.uuid(),
  version: z.number().int().positive(),
  assigneeMembershipId: z.uuid().nullable(),
  canAssign: z.boolean(),
  items: z.array(z.object({
    membershipId: z.uuid(),
    displayName: z.string().min(1),
    roleCode: z.string().min(1),
    isMe: z.boolean(),
  })),
});
export type MaintenanceAssignees = z.infer<typeof maintenanceAssigneesSchema>;
