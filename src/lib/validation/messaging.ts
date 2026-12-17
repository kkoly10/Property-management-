import { z } from "zod";

export const sendConversationMessageSchema = z.object({
  bodyText: z.string().trim().min(1, "Write a message before sending.").max(10_000, "Messages must be 10,000 characters or fewer."),
});


export const conversationSendReceipt = z.object({
  conversationId: z.uuid(),
  messageId: z.uuid(),
  bodyText: z.string().min(1),
  sentAt: z.iso.datetime({ offset: true }),
  conversationVersion: z.number().int().positive(),
});

export const conversationSendRejection = z.object({
  error: z.string().min(1),
  code: z.enum([
    "AUTHENTICATION_REQUIRED",
    "CONVERSATION_NOT_FOUND",
    "CONVERSATION_NOT_OPEN",
    "CONVERSATION_SCOPE_DENIED",
    "IDEMPOTENCY_CONFLICT",
    "IDEMPOTENCY_KEY_REQUIRED",
    "INVALID_MESSAGE_BODY",
  ]),
});

export type ConversationSendRejectionCode = z.infer<typeof conversationSendRejection>["code"];

export const conversationMessageAnchor = (messageId: string) => `message-${messageId}`;
