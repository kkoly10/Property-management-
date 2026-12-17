import { z } from "zod";

const date = z.iso.date();
const commandScope = {
  organizationId: z.uuid(),
  idempotencyKey: z.uuid(),
  expectedVersion: z.number().int().nonnegative().max(2_147_483_646),
};

export const closeoutCommand = z.discriminatedUnion("action", [
  z.strictObject({ ...commandScope, action: z.literal("plan"), effectiveOn: date }),
  z.strictObject({ ...commandScope, action: z.literal("cancel") }),
  z.strictObject({ ...commandScope, action: z.literal("record_return"), effectiveOn: date, returnConfirmed: z.literal(true),
    expectedActorId: z.uuid().optional() }),
]);
export type CloseoutCommand = z.infer<typeof closeoutCommand>;

export const closeoutReceipt = z.object({
  tenancyId: z.uuid(),
  state: z.enum(["open", "planned", "canceled", "returned"]),
  version: z.number().int().nonnegative(),
  plannedReturnOn: date.nullable(),
  returnedOn: date.nullable(),
});

export const closeoutRejection = z.object({ rejected: z.literal(true), error: z.string() });

export function readCloseoutCommandReceipt(value: unknown, tenancyId: string, command: CloseoutCommand) {
  const parsed = closeoutReceipt.safeParse(value);
  if (!parsed.success || parsed.data.tenancyId !== tenancyId || parsed.data.version !== command.expectedVersion + 1) return null;
  const receipt = parsed.data;
  if (command.action === "record_return") return receipt.state === "returned" && receipt.returnedOn === command.effectiveOn ? receipt : null;
  if (receipt.returnedOn !== null) return null;
  if (command.action === "plan") return receipt.state === "planned" && receipt.plannedReturnOn === command.effectiveOn ? receipt : null;
  return receipt.state === "canceled" && receipt.plannedReturnOn === null ? receipt : null;
}

export const tenancyCloseout = closeoutReceipt.extend({
  propertyId: z.uuid(),
  propertyName: z.string(),
  householdName: z.string(),
  unitCode: z.string(),
  tenancyStatus: z.enum(["scheduled", "active", "notice_given", "move_out_in_progress", "closed"]),
  leaseStart: date,
  leaseEnd: date.nullable(),
  possessionStart: date,
  localToday: date,
  canManage: z.boolean(),
  accounting: z.object({
    currency: z.enum(["USD", "CAD", "MXN"]),
    balanceMinor: z.string().regex(/^-?\d+$/),
    openCharges: z.number().int().nonnegative(),
    unsettledPayments: z.number().int().nonnegative(),
  }).nullable(),
});

export type TenancyCloseout = z.infer<typeof tenancyCloseout>;
