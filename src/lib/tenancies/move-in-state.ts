import { z } from "zod";

const moveInHistoryVersion = z.number().int().positive().max(2_147_483_647);
const moveInEvent = z.object({
  action: z.enum(["plan", "no_show", "handover"]),
  date: z.iso.date(),
  version: moveInHistoryVersion,
});

export const moveInHistoryPage = z.object({
  tenancyId: z.uuid(),
  events: z.array(moveInEvent),
  nextBeforeVersion: moveInHistoryVersion.nullable(),
});

export function moveInHistoryCursor(value: unknown, tenancyId: string) {
  if (typeof value !== "string" || !value.startsWith(tenancyId + ".")) return null;
  const cursor = value.slice(tenancyId.length + 1);
  if (!/^[1-9]\d{0,9}$/.test(cursor)) return null;
  const version = moveInHistoryVersion.safeParse(Number(cursor));
  return version.success ? version.data : null;
}

export const moveInState = z.object({
  tenancyId: z.uuid(),
  status: z.enum(["scheduled", "active", "notice_given", "move_out_in_progress", "closed"]),
  localToday: z.iso.date(),
  startOn: z.iso.date(),
  endOn: z.iso.date().nullable(),
  inventoryBlocked: z.boolean().optional(),
  canManage: z.boolean(),
  version: z.number().int().nonnegative(),
  state: z.enum(["unplanned", "planned", "no_show", "handed_over"]),
  plannedOn: z.iso.date().nullable(),
  handedOverOn: z.iso.date().nullable(),
  keysTransferred: z.number().int().nonnegative().nullable(),
  conditionReference: z.string().nullable(),
  events: z.array(moveInEvent),
});

export type MoveInState = z.infer<typeof moveInState>;

const appointmentReceipt = z.object({
  tenancyId: z.uuid(), version: moveInHistoryVersion, state: z.enum(["planned", "no_show"]),
});

export function readMoveInAppointmentReceipt(value: unknown, expected: {
  tenancyId: string; expectedVersion: number; action: "plan" | "no_show";
}) {
  const receipt = appointmentReceipt.safeParse(value);
  const state = expected.action === "plan" ? "planned" : "no_show";
  if (!receipt.success || receipt.data.tenancyId !== expected.tenancyId || receipt.data.version !== expected.expectedVersion + 1
    || receipt.data.state !== state) return null;
  return receipt.data;
}

const handoverReceipt = z.object({ tenancyId: z.uuid(), version: moveInHistoryVersion, state: z.literal("handed_over") });

export function readMoveInHandoverReceipt(value: unknown, expected: { tenancyId: string; expectedVersion: number }) {
  const receipt = handoverReceipt.safeParse(value);
  if (!receipt.success || receipt.data.tenancyId !== expected.tenancyId || receipt.data.version !== expected.expectedVersion + 1) return null;
  return receipt.data;
}

const financialBlocker = z.enum(["charges", "payments", "ledger_entries", "deposit_records"]);
export const reservationReleaseState = z.object({
  canRelease: z.boolean(),
  releasedAt: z.string().nullable(),
  evidenceReference: z.string().nullable(),
  financialBlockers: z.array(financialBlocker).min(1).max(4).optional(),
});

const reservationReleaseReceipt = z.object({
  tenancyId: z.uuid(), releasedAt: z.iso.datetime({ offset: true }), replayed: z.boolean(),
});

export function readReservationReleaseReceipt(value: unknown, tenancyId: string) {
  const receipt = reservationReleaseReceipt.safeParse(value);
  return receipt.success && receipt.data.tenancyId === tenancyId ? receipt.data : null;
}
