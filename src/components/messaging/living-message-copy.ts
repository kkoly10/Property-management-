import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { ConversationMessage, ConversationSummary } from "@/lib/data/messaging";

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
