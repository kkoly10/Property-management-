import type { ActionState } from "@/lib/actions/state";
import type { entityBookDraftSchema } from "@/lib/validation/onboarding";
import type { z } from "zod";

export type EntityBookDraft = z.infer<typeof entityBookDraftSchema>;
export type EntitySetupActionState = ActionState & { revision?: number };
