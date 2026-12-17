import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { ConversationMessage, ConversationSummary } from "@/lib/data/messaging";
import type { ConversationSendRejectionCode } from "@/lib/validation/messaging";

export const conversationComposerCopy = {
  "en-US": {
    field: "Message",
    placeholder: "Write a message…",
    closed: "This conversation is closed.",
    send: "Send",
    sending: "Sending…",
    confirm: "Confirm send",
    uncertain: "The send could not be confirmed. Confirm the same reply to check whether it was sent.",
    stillUnconfirmed: "Your original reply is still unconfirmed.",
  },
  "es-MX": {
    field: "Mensaje",
    placeholder: "Escribe un mensaje…",
    closed: "Esta conversación está cerrada.",
    send: "Enviar",
    sending: "Enviando…",
    confirm: "Confirmar envío",
    uncertain: "No se pudo confirmar el envío. Confirma este mismo mensaje para saber si ya se envió.",
    stillUnconfirmed: "Tu mensaje original sigue sin confirmarse.",
  },
} as const satisfies Record<AuthEntryLocale, Record<string, string>>;

const spanishSendRejections: Record<ConversationSendRejectionCode, string> = {
  AUTHENTICATION_REQUIRED: "Inicia sesión para enviar un mensaje.",
  CONVERSATION_NOT_FOUND: "No se encontró la conversación.",
  CONVERSATION_NOT_OPEN: conversationComposerCopy["es-MX"].closed,
  CONVERSATION_SCOPE_DENIED: "Ya no puedes responder en esta conversación.",
  IDEMPOTENCY_CONFLICT: "El reintento ya no coincide con el mensaje original.",
  IDEMPOTENCY_KEY_REQUIRED: "Falta la referencia del envío.",
  INVALID_MESSAGE_BODY: "Revisa el mensaje e inténtalo de nuevo.",
};

export type ConversationSendIssue =
  | { kind: "uncertain" }
  | { kind: "rejected"; rejection: { code: ConversationSendRejectionCode; error: string }; confirming: boolean };

export function conversationSendIssueMessage(issue: ConversationSendIssue, locale: AuthEntryLocale) {
  const copy = conversationComposerCopy[locale];
  if (issue.kind === "uncertain") return copy.uncertain;

  const rejection = locale === "es-MX" ? spanishSendRejections[issue.rejection.code] : issue.rejection.error;
  return issue.confirming ? `${rejection} ${copy.stillUnconfirmed}` : rejection;
}

const spanishStatuses: Record<ConversationSummary["status"], string> = {
  open: "Abierta",
  closed: "Cerrada",
  archived: "Archivada",
};

const spanishSenders: Record<ConversationMessage["senderType"], string> = {
  member: "Administración de la propiedad",
  resident: "Residente",
  owner: "Propietario",
  system: "Sistema",
};

export function conversationStatus(status: ConversationSummary["status"], locale: AuthEntryLocale) {
  return locale === "es-MX" ? spanishStatuses[status] : status;
}

export function conversationSender(message: ConversationMessage, locale: AuthEntryLocale) {
  if (locale === "en-US") return message.senderLabel;
  return message.isMine ? "Tú" : spanishSenders[message.senderType];
}

export function conversationTimestamp(value: string, locale: AuthEntryLocale = "en-US") {
  return new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(value));
}
