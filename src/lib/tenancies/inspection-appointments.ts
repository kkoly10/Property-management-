import { z } from "zod";
import { inspectionCursor, inspectionPurpose } from "./condition-inspection";

const appointmentLocalTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
const appointmentStatus = z.enum(["scheduled", "canceled", "report_linked"]);

const appointment = z.object({
  id: z.uuid(),
  purpose: inspectionPurpose,
  scheduledLocal: appointmentLocalTime,
  timeZone: z.string(),
  startsAt: z.iso.datetime({ offset: true }),
  status: appointmentStatus,
  version: z.number().int().positive(),
  inspectionId: z.uuid().nullable(),
  cancellationReason: z.string().nullable(),
  assigneeMembershipId: z.uuid().nullable(),
  assigneeLabel: z.string().nullable(),
  assignmentEnded: z.boolean(),
  episodeEnded: z.boolean(),
});

export const inspectionAppointments = z.object({
  timeZone: z.string(),
  canManage: z.boolean(),
  allowedPurposes: z.array(inspectionPurpose),
  candidates: z.array(z.object({ membershipId: z.uuid(), label: z.string() })),
  planned: z.array(appointment).max(3),
  history: z.array(appointment).max(25),
  nextCursor: inspectionCursor.nullable(),
});
export type InspectionAppointments = z.infer<typeof inspectionAppointments>;
export type InspectionAppointment = z.infer<typeof appointment>;

const commandFields = z.object({
  organizationId: z.uuid(),
  tenancyId: z.uuid(),
  id: z.uuid(),
  operationId: z.uuid(),
  expectedVersion: z.string().regex(/^\d{1,10}$/).transform(Number),
});

export const inspectionAppointmentCommand = z.discriminatedUnion("command", [
  commandFields.extend({
    command: z.literal("schedule"), purpose: inspectionPurpose, scheduledLocal: appointmentLocalTime,
    assigneeMembershipId: z.uuid().nullable(),
  }),
  commandFields.extend({
    command: z.literal("change"), scheduledLocal: appointmentLocalTime, assigneeMembershipId: z.uuid().nullable(),
  }),
  commandFields.extend({ command: z.literal("cancel"), reason: z.string().trim().min(3).max(500) }),
  commandFields.extend({ command: z.literal("link_report"), inspectionId: z.uuid() }),
]);

export const inspectionAppointmentReceipt = appointment.pick({ id: true, version: true, status: true });
