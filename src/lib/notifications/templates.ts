import "server-only";
import { z } from "zod";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { relationshipInvitationPath } from "@/lib/auth/relationship-invitation-path";
import { homeLabel as formatHomeLabel } from "@/lib/format/home-label";
import { staffInvitationPath } from "@/lib/auth/staff-invitation-path";
import { originForAudience, rentalsOrigin, type LinkAudience } from "@/lib/runtime/host";
import { EMAIL_CHROME } from "@/lib/notifications/email-brand";
import { isRentalInquiryTopic, rentalInquiryTopicLabels } from "@/lib/rental-inquiry-topics";
import { isRentalLifecycleTemplate, rentalLifecycleCopy, type RentalLifecycleTemplate } from "./rental-lifecycle-copy";

/**
 * Transactional message bodies for the notification worker.
 *
 * ── Structured, and plain text derived from the structure ────────────────────────────────────────
 *
 * A template used to return a subject and a wall of prose, and the HTML renderer reconstructed the
 * call to action by running a regex over it. Templates now declare what a message IS — heading,
 * paragraphs, detail rows, one call to action, one security note — and BOTH parts are generated from
 * that single description. The plain-text body is composed here from the same fields the HTML uses, so
 * the two halves of a multipart message cannot drift apart: there is no second copy to forget.
 *
 * ── Locale ───────────────────────────────────────────────────────────────────────────────────────
 *
 * Locales are `en-US | es-MX | en-CA | fr-CA`; templates are written per base language and resolved
 * with an English fallback, so a new regional locale never drops a transactional message. Every
 * visible string resolves through that language — including the chrome (button fallback text, footer,
 * preference link, security note) in `email-brand.ts`. A Spanish body with an English footer is an
 * English email with a translated paragraph.
 *
 * ── Only capabilities that exist ─────────────────────────────────────────────────────────────────
 *
 * Invitation copy names what the recipient can actually do on the surface they are being invited to.
 * Resident mail does not promise online payment, because the payment provider is not activated for the
 * pilot and an invitation that opens onto a missing feature is a broken promise on first login. No
 * message claims an uploaded file has been inspected for malware, because scanning is deliberately not
 * active. Nothing here is marketing copy; these are operational messages.
 */
export type NotificationLanguage = "en" | "es" | "fr";

export type NotificationDetail = { label: string; value: string };

export type RenderedNotification = {
  subject: string;
  /** The plain-text part, composed from the structured fields below. Always sent. */
  body: string;
  /** Preview text shown beside the subject in a mail list. */
  preheader?: string;
  /**
   * The message's prose, separate from `body`.
   *
   * `body` is the finished plain-text part and therefore contains everything — heading, prose, detail
   * lines, link, security note. The HTML side needs the prose ALONE, because it renders the other
   * elements itself; handing it `body` made it print them a second time.
   */
  paragraphs?: string[];
  heading?: string;
  ctaLabel?: string;
  ctaUrl?: string;
  details?: NotificationDetail[];
  securityNote?: string;
  language?: NotificationLanguage;
};

export type NotificationJobForRender = {
  templateCode: string;
  locale: string;
  payload: Record<string, unknown>;
  /**
   * The RECIPIENT's surface, where the template code cannot say it.
   *
   * `document_delivered` is the case: the same template reaches residents, owners and vendor contacts,
   * so its code identifies the message but not the portal. The worker resolves this from the delivery
   * row's `recipient_relationship_type` and passes it in — and it must do so BEFORE rendering, because
   * the portal link is part of what is rendered. Absent means "not resolved", and a template that
   * needs it then declines to guess rather than linking somebody to a console they cannot open.
   */
  audience?: LinkAudience | null;
};

export function resolveLanguage(locale: string): NotificationLanguage {
  const base = locale.slice(0, 2).toLowerCase();
  if (base === "es") return "es";
  if (base === "fr") return "fr";
  return "en";
}

/** Payload values are operator/resident supplied. Keep them inert: single line, bounded, no markup. */
function text(value: unknown, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  const raw = typeof value === "string" ? value : String(value);
  return raw.replace(/[\r\n]+/g, " ").replace(/[<>]/g, "").trim().slice(0, 200) || fallback;
}

/**
 * A human role name.
 *
 * `roleCode` is an internal identifier — `org_owner`, `maintenance_coordinator` — and rendering it raw
 * put "invited to join Crecy as org_owner" in front of the person being invited. The mapping lives
 * here rather than in the payload so it resolves in the RECIPIENT's language; a label pre-rendered at
 * queue time would pick one language and ship it to everyone. An unknown code falls back to the
 * generic wording rather than leaking a new identifier the same way.
 */
const ROLE_LABELS: Record<string, Record<NotificationLanguage, string>> = {
  org_owner: { en: "Owner", es: "Propietario", fr: "Propriétaire" },
  org_admin: { en: "Administrator", es: "Administrador", fr: "Administrateur" },
  property_manager: { en: "Property manager", es: "Gestor de propiedades", fr: "Gestionnaire immobilier" },
  leasing_agent: { en: "Leasing agent", es: "Agente de arrendamiento", fr: "Agent de location" },
  accountant: { en: "Accountant", es: "Contador", fr: "Comptable" },
  maintenance_coordinator: { en: "Maintenance coordinator", es: "Coordinador de mantenimiento", fr: "Coordinateur de maintenance" },
  maintenance_technician: { en: "Maintenance technician", es: "Técnico de mantenimiento", fr: "Technicien de maintenance" },
  read_only_auditor: { en: "Read-only auditor", es: "Auditor de solo lectura", fr: "Auditeur de lecture seule" },
};

const GENERIC_ROLE: Record<NotificationLanguage, string> = {
  en: "Team member",
  es: "Miembro del equipo",
  fr: "Membre de l'équipe",
};

function roleLabel(value: unknown, language: NotificationLanguage): string {
  const code = typeof value === "string" ? value.trim() : "";
  return ROLE_LABELS[code]?.[language] ?? GENERIC_ROLE[language];
}

/**
 * An absolute link for ONE audience.
 *
 * NEXT_PUBLIC_SITE_URL means the operator application (app.crecyos.com), so using it for every
 * recipient sent residents and owners into Crecy OS. The audience comes from the template code, which
 * IS the relationship: staff_invitation is an operator, owner_invitation is an owner.
 */
function link(path: string, audience: LinkAudience): string {
  const origin = originForAudience(audience);
  return origin ? `${origin}${path}` : path;
}

function inquiryVerificationLink(p: Record<string, unknown>): string {
  const token = typeof p.verificationToken === "string" ? p.verificationToken.trim().toLowerCase() : "";
  const origin = rentalsOrigin();
  if (!origin || !/^[0-9a-f]{64}$/.test(token)) {
    return origin ? `${origin}/inquiries/verify` : "/inquiries/verify";
  }
  return `${origin}/inquiries/verify#token=${encodeURIComponent(token)}`;
}

function inquiryWorkspaceLink(p: Record<string, unknown>): string | undefined {
  const unit = z.uuid().safeParse(p.unitId);
  const origin = originForAudience("operator");
  if (!unit.success || !origin) return undefined;
  const reference = inquiryReference(p);
  return `${origin}/app/rentals/${unit.data}/inquiries${reference ? `?ref=${reference}` : ""}`;
}

function inquiryReference(p: Record<string, unknown>): string | null {
  const reference = p.inquiryReference;
  return typeof reference === "string" && /^INQ-[0-9A-F]{12}$/.test(reference) ? reference : null;
}

const INQUIRY_SUMMARY_LABELS = {
  en: { listing: "Listing", topic: "Topic", general: "General rental question", reference: "Inquiry reference" },
  es: { listing: "Anuncio", topic: "Tema", general: "Pregunta general sobre el alquiler", reference: "Referencia de la consulta" },
  fr: { listing: "Annonce", topic: "Sujet", general: "Question générale sur la location", reference: "Référence de la question" },
};

function inquirySummary(p: Record<string, unknown>, language: NotificationLanguage): NotificationDetail[] {
  const labels = INQUIRY_SUMMARY_LABELS[language];
  const title = typeof p.listingTitle === "string" ? text(p.listingTitle) : "";
  const topic = isRentalInquiryTopic(p.topic) ? rentalInquiryTopicLabels[p.topic][language] : labels.general;
  const reference = inquiryReference(p);

  return [
    ...(title ? [{ label: labels.listing, value: title }] : []),
    { label: labels.topic, value: topic },
    ...(reference ? [{ label: labels.reference, value: reference }] : []),
  ];
}

function applicationVerificationLink(p: Record<string, unknown>, fragment: "token" | "recovery" = "token"): string {
  const token = typeof p.verificationToken === "string" ? p.verificationToken.trim().toLowerCase() : "";
  const origin = rentalsOrigin();
  if (!origin || !/^[0-9a-f]{64}$/.test(token)) {
    return origin ? `${origin}/applications/verify` : "/applications/verify";
  }
  return `${origin}/applications/verify#${fragment}=${encodeURIComponent(token)}`;
}

function applicationReferenceDetails(p: Record<string, unknown>, label: string): NotificationDetail[] {
  const reference = typeof p.applicationReference === "string" ? p.applicationReference : "";
  return /^APP-[0-9A-F]{12}$/.test(reference) ? [{ label, value: reference }] : [];
}

function tourVerificationLink(p: Record<string, unknown>): string {
  const token = typeof p.verificationToken === "string" ? p.verificationToken.trim().toLowerCase() : "";
  const origin = rentalsOrigin();
  if (!origin || !/^[0-9a-f]{64}$/.test(token)) {
    return origin ? `${origin}/tours/verify` : "/tours/verify";
  }
  return `${origin}/tours/verify#token=${encodeURIComponent(token)}`;
}

function tourConversationLink(reference: unknown): string | undefined {
  const origin = rentalsOrigin();
  if (origin && typeof reference === "string" && /^TOUR-[0-9A-F]{12}$/.test(reference)) {
    return `${origin}/inquiries/conversation?ref=${reference}`;
  }
}

function formatZonedDateTime(value: unknown, zone: unknown, language: NotificationLanguage): string {
  if (typeof value !== "string" || typeof zone !== "string" || !value.trim() || !zone.trim()) return "";
  try {
    const locale = language === "es" ? "es-MX" : language === "fr" ? "fr-CA" : "en-US";
    return new Intl.DateTimeFormat(locale, {
      timeZone: zone.trim(), weekday: "short", month: "short", day: "numeric", year: "numeric",
      hour: "numeric", minute: "2-digit", timeZoneName: "short",
    }).format(new Date(value));
  } catch {
    return "";
  }
}

/**
 * Where a delivered document actually lives, for THIS recipient.
 *
 * The portal path is not shared. `/documents` is the Crecy Living resident surface; an owner's is
 * `/owner/documents` on the owner origin; a vendor contact has no portal at all, because Crecy Vendor
 * is a reserved surface with nothing behind it (FD-037).
 *
 * This used to be `link("/documents", "operator")` for every recipient — the resident path on the
 * OPERATOR origin, which is a page that exists for nobody being emailed. An owner was sent to a
 * resident route on a console they have no account on, and a vendor to the same.
 *
 * Returning null is the honest answer for an unresolved or portal-less recipient. The caller then
 * renders no button rather than a link that fails one click later, which is not an improvement on
 * failing zero clicks later.
 */
function documentPortalUrl(audience: LinkAudience | null | undefined): string | null {
  if (audience === "resident") return link("/documents", "resident");
  if (audience === "owner") return link("/owner/documents", "owner");
  return null;
}

/**
 * The one link in an invitation email.
 *
 * `authTokenHash` is a Supabase magic-link token hash, minted by the route with `generateLink` and
 * attached to the queued job by a `service_role`-only command. The link is BUILT HERE, from this
 * worker's own origin, rather than carried in the payload: a URL supplied by a caller is a URL the
 * Crecy worker would then send under Crecy's From domain and branding, which is a phishing primitive
 * wearing our own envelope. The payload carries an opaque hash; the destination is never negotiable.
 *
 * Opening it lands on Crecy's `/auth/confirm`, which redeems the hash server-side with
 * `verifyOtp({ type: "magiclink", token_hash })`, writes the session to cookies, and then redirects to
 * `next`, the invitation acceptance path with the Crecy token. The recipient then accepts explicitly.
 *
 * `next` stays relative on purpose. `/auth/confirm` re-validates it with `safeRedirectPath` and builds
 * the final redirect from its own origin, so nothing here can steer a just-signed-in user off-site.
 *
 * When the hash is absent the message falls back to the bare acceptance link with the Crecy token.
 * That fallback exists for jobs queued BEFORE this shipped, which made no one-click promise and must
 * still deliver. It is not a degradation path for a new invitation: a job the command marked
 * `authTokenRequired` is refused by the worker rather than rendered this way, because this template's
 * own copy says opening the link signs the recipient in, and without the credential that is false.
 */
function invitationCta(p: Record<string, unknown>, path: "/invitations/accept" | "/settings/team/accept", audience: LinkAudience, locale: AuthEntryLocale = "en-US"): string {
  const candidate = typeof p.invitationToken === "string" ? p.invitationToken.trim() : "";
  // base64url only — the shape the invitation route mints. Anything else is not appended.
  const token = /^[A-Za-z0-9_-]+$/.test(candidate) ? candidate : null;
  const acceptPath = path === "/invitations/accept" ? relationshipInvitationPath(token, locale) : staffInvitationPath(token, locale);

  const hash = typeof p.authTokenHash === "string" ? p.authTokenHash.trim() : "";
  const origin = originForAudience(audience);
  if (!origin || !/^[A-Za-z0-9_-]{16,512}$/.test(hash)) return link(acceptPath, audience);

  const url = new URL("/auth/confirm", origin);
  url.searchParams.set("token_hash", hash);
  url.searchParams.set("type", "magiclink");
  url.searchParams.set("next", acceptPath);
  if (locale === "es-MX") url.searchParams.set("lang", locale);
  return url.toString();
}

/** `2026-09-18T10:00:00Z` -> `2026-09-18`. A time of day is noise in an expiry a person reads. */
function dateOnly(value: unknown): string | null {
  const raw = typeof value === "string" ? value.trim() : "";
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
}

type Composed = {
  subject: string;
  heading: string;
  paragraphs: string[];
  details?: NotificationDetail[];
  ctaLabel?: string;
  ctaUrl?: string;
  securityNote?: string;
};

/**
 * Compose both halves of the message from one description.
 *
 * The plain-text part is built here rather than written by hand, which is what guarantees it carries
 * the same heading, the same facts, the same link and the same security note as the HTML. A text-only
 * client gets a complete message, not a stub.
 */
function compose(parts: Composed, language: NotificationLanguage): RenderedNotification {
  const lines: string[] = [parts.heading, ...parts.paragraphs];
  if (parts.details?.length) {
    lines.push(parts.details.map((d) => `${d.label}: ${d.value}`).join("\n"));
  }
  if (parts.ctaUrl) {
    lines.push(parts.ctaLabel ? `${parts.ctaLabel}: ${parts.ctaUrl}` : parts.ctaUrl);
  }
  if (parts.securityNote) lines.push(parts.securityNote);

  return {
    subject: parts.subject,
    body: lines.join("\n\n"),
    preheader: parts.paragraphs[0] ?? parts.subject,
    paragraphs: parts.paragraphs,
    heading: parts.heading,
    ...(parts.ctaLabel ? { ctaLabel: parts.ctaLabel } : {}),
    ...(parts.ctaUrl ? { ctaUrl: parts.ctaUrl } : {}),
    ...(parts.details?.length ? { details: parts.details } : {}),
    ...(parts.securityNote ? { securityNote: parts.securityNote } : {}),
    language,
  };
}

/** Shared invitation shape: the same facts in three languages, differing only in wording. */
function invitationDetails(
  p: Record<string, unknown>,
  language: NotificationLanguage,
  options: { organization: string; withRole?: boolean },
): NotificationDetail[] {
  const chrome = EMAIL_CHROME[language];
  const details: NotificationDetail[] = [{ label: chrome.organizationLabel, value: options.organization }];
  if (options.withRole) details.push({ label: chrome.roleLabel, value: roleLabel(p.roleCode, language) });
  const expires = dateOnly(p.expiresAt);
  if (expires) details.push({ label: chrome.invitationOpenUntilLabel, value: expires });
  return details;
}

type TemplateBuilder = (payload: Record<string, unknown>, audience?: LinkAudience | null) => RenderedNotification;

const ORG_FALLBACK: Record<NotificationLanguage, string> = {
  en: "your property manager",
  es: "tu administrador",
  fr: "votre gestionnaire",
};

// ---------------------------------------------------------------------------------------------------
// Operational mail: maintenance, rent, receipts and owner reporting. Queued by
// private.queue_operational_notifications and public.queue_overdue_rent_reminders. The facts come from
// the payload; amounts and dates are formatted here, in the recipient's language.

const MONEY_LOCALE: Record<NotificationLanguage, string> = { en: "en-US", es: "es-MX", fr: "fr-CA" };

function money(p: Record<string, unknown>, language: NotificationLanguage): string {
  const amount = typeof p.amountMinor === "number" ? p.amountMinor : Number(p.amountMinor);
  const currency = typeof p.currencyCode === "string" ? p.currencyCode : "";
  if (!Number.isSafeInteger(amount) || amount < 0 || !["USD", "CAD", "MXN"].includes(currency)) return "";
  return new Intl.NumberFormat(MONEY_LOCALE[language], { style: "currency", currency }).format(amount / 100);
}

function day(value: unknown, language: NotificationLanguage): string {
  const date = dateOnly(value);
  if (!date) return "";
  return new Intl.DateTimeFormat(MONEY_LOCALE[language], { dateStyle: "long", timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

// A booked visit, in the property's time zone with its abbreviation, so the email shows the same local
// time as the portal. Anything unparseable gives "" and the template falls back to "open the request".
/** The note staff wrote for the resident, whitespace-trimmed and capped like the database column. */
function residentNote(p: Record<string, unknown>): string {
  if (typeof p.residentNote !== "string") return "";
  return p.residentNote.replace(/\s*[\r\n]+\s*/g, " ").replace(/[<>]/g, "").trim().slice(0, 1000);
}

function visitWindow(p: Record<string, unknown>, language: NotificationLanguage): string {
  const start = new Date(typeof p.scheduledStart === "string" ? p.scheduledStart : "");
  const end = new Date(typeof p.scheduledEnd === "string" ? p.scheduledEnd : "");
  if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) return "";
  const options: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
  const zone = typeof p.timeZone === "string" && p.timeZone ? p.timeZone : "UTC";
  try {
    return new Intl.DateTimeFormat(MONEY_LOCALE[language], { ...options, timeZone: zone }).formatRange(start, end);
  } catch {
    return new Intl.DateTimeFormat(MONEY_LOCALE[language], { ...options, timeZone: "UTC" }).formatRange(start, end);
  }
}

function idOf(value: unknown): string | null {
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : null;
}

function homeLabel(p: Record<string, unknown>, language: NotificationLanguage): string {
  return formatHomeLabel(text(p.propertyName), text(p.unitCode), language, ", ", { midSentence: true });
}

function moveOutLink(p: Record<string, unknown>): string {
  const id = idOf(p.tenancyId);
  return link(id ? `/app/tenancies/${id}/closeout` : "/app/payments", "operator");
}

function idLink(prefix: string, value: unknown, audience: LinkAudience, fallback: string): string {
  const id = idOf(value);
  return link(id ? `${prefix}/${id}` : fallback, audience);
}

const DETAIL_LABELS: Record<NotificationLanguage, Record<"reference" | "category" | "priority" | "property" | "amount" | "due" | "period" | "item", string>> = {
  en: { reference: "Reference", category: "Category", priority: "Requested priority", property: "Property", amount: "Amount", due: "Due date", period: "Period", item: "For" },
  es: { reference: "Referencia", category: "Categoría", priority: "Prioridad solicitada", property: "Propiedad", amount: "Monto", due: "Fecha de vencimiento", period: "Periodo", item: "Concepto" },
  fr: { reference: "Référence", category: "Catégorie", priority: "Priorité demandée", property: "Propriété", amount: "Montant", due: "Échéance", period: "Période", item: "Objet" },
};

const PRIORITY_LABELS: Record<NotificationLanguage, Record<string, string>> = {
  en: { low: "Low", medium: "Medium", high: "High", emergency: "Emergency" },
  es: { low: "Baja", medium: "Media", high: "Alta", emergency: "Emergencia" },
  fr: { low: "Basse", medium: "Moyenne", high: "Haute", emergency: "Urgence" },
};

function details(rows: Array<[string, string]>): NotificationDetail[] {
  return rows.filter(([, value]) => value).map(([label, value]) => ({ label, value }));
}

function requestDetails(p: Record<string, unknown>, language: NotificationLanguage): NotificationDetail[] {
  const labels = DETAIL_LABELS[language];
  const place = formatHomeLabel(text(p.propertyName), text(p.unitCode), language);
  return details([
    [labels.reference, text(p.publicReference)],
    [labels.property, place],
    [labels.category, text(p.category)],
    [labels.priority, PRIORITY_LABELS[language][text(p.priorityRequested)] ?? ""],
  ]);
}

/** The scope a dispatcher typed, on one line and without markup, as it reaches a vendor's inbox. */
function vendorScope(p: Record<string, unknown>): string {
  if (typeof p.scope !== "string") return "";
  return p.scope.replace(/\s*[\r\n]+\s*/g, " ").replace(/[<>]/g, "").trim().slice(0, 600);
}

const VENDOR_JOB_LABELS: Record<NotificationLanguage, { reference: string; property: string; address: string }> = {
  en: { reference: "Reference", property: "Property", address: "Address" },
  es: { reference: "Referencia", property: "Propiedad", address: "Dirección" },
  fr: { reference: "Référence", property: "Propriété", address: "Adresse" },
};

function vendorJobDetails(p: Record<string, unknown>, language: NotificationLanguage): NotificationDetail[] {
  const labels = VENDOR_JOB_LABELS[language];
  return details([
    [labels.reference, text(p.publicReference)],
    [labels.property, homeLabel(p, language)],
    [labels.address, text(p.address)],
  ]);
}

const OPERATIONAL_TEMPLATES: Record<string, Record<NotificationLanguage, TemplateBuilder>> = {
  // A page: a resident reported an emergency and this person is on call, or nobody answered the first page.
  // The subject leads with the place so a lock screen or a text says where to go.
  urgent_repair_page: {
    en: (p) => compose({
      subject: `Urgent repair at ${formatHomeLabel(text(p.propertyName), text(p.unitCode), "en") || "a property"}: ${text(p.title, "emergency reported")}`,
      heading: p.stage === "escalated" ? "Nobody has answered an urgent repair" : "A resident reported an emergency",
      paragraphs: [
        p.stage === "escalated"
          ? "The person on call has not responded and the request is still untriaged. You are receiving this as a backup."
          : "You are on call for this property, or responsible for the request. Contact the resident and arrange help now.",
        "Open the request and choose \u201cI\u2019m on it\u201d so the rest of the team is not paged. Anyone in danger should call 911.",
      ],
      details: requestDetails(p, "en"),
      ctaLabel: "Open the request",
      ctaUrl: idLink("/app/maintenance", p.requestId, "operator", "/app/maintenance"),
    }, "en"),
    es: (p) => compose({
      subject: `Reparación urgente en ${formatHomeLabel(text(p.propertyName), text(p.unitCode), "es") || "una propiedad"}: ${text(p.title, "emergencia reportada")}`,
      heading: p.stage === "escalated" ? "Nadie ha respondido a una reparación urgente" : "Un residente reportó una emergencia",
      paragraphs: [
        p.stage === "escalated"
          ? "La persona de guardia no ha respondido y la solicitud sigue sin revisar. Recibes este aviso como respaldo."
          : "Estás de guardia para esta propiedad o eres responsable de la solicitud. Contacta al residente y organiza ayuda ahora.",
        "Abre la solicitud y elige \u201cMe encargo\u201d para que no se avise al resto del equipo. Si alguien está en peligro, debe llamar al 911.",
      ],
      details: requestDetails(p, "es"),
      ctaLabel: "Abrir la solicitud",
      ctaUrl: idLink("/app/maintenance", p.requestId, "operator", "/app/maintenance"),
    }, "es"),
    fr: (p) => compose({
      subject: `Réparation urgente à ${formatHomeLabel(text(p.propertyName), text(p.unitCode), "fr") || "une propriété"} : ${text(p.title, "urgence signalée")}`,
      heading: p.stage === "escalated" ? "Personne n'a répondu à une réparation urgente" : "Un résident a signalé une urgence",
      paragraphs: [
        p.stage === "escalated"
          ? "La personne de garde n'a pas répondu et la demande n'est toujours pas traitée. Vous recevez ce message en renfort."
          : "Vous êtes de garde pour cette propriété ou responsable de la demande. Contactez le résident et organisez l'aide maintenant.",
        "Ouvrez la demande et choisissez \u00ab Je m'en occupe \u00bb pour que le reste de l'équipe ne soit pas alerté. En cas de danger, appelez le 911.",
      ],
      details: requestDetails(p, "fr"),
      ctaLabel: "Ouvrir la demande",
      ctaUrl: idLink("/app/maintenance", p.requestId, "operator", "/app/maintenance"),
    }, "fr"),
  },

  maintenance_request_submitted_operator: {
    en: (p) => compose({
      subject: `New maintenance request: ${text(p.title, "a resident needs help")}`,
      heading: "New maintenance request",
      paragraphs: [
        `A resident reported a problem${text(p.propertyName) ? ` at ${text(p.propertyName)}` : ""}. It is assigned to you.`,
        "Open the request to read the details, see any photos and arrange the work.",
      ],
      details: requestDetails(p, "en"),
      ctaLabel: "Open the request",
      ctaUrl: idLink("/app/maintenance", p.requestId, "operator", "/app/maintenance"),
    }, "en"),
    es: (p) => compose({
      subject: `Nueva solicitud de mantenimiento: ${text(p.title, "un residente necesita ayuda")}`,
      heading: "Nueva solicitud de mantenimiento",
      paragraphs: [
        `Un residente reportó un problema${text(p.propertyName) ? ` en ${text(p.propertyName)}` : ""}. Está asignada a ti.`,
        "Abre la solicitud para ver los detalles y las fotos, y organizar el trabajo.",
      ],
      details: requestDetails(p, "es"),
      ctaLabel: "Abrir la solicitud",
      ctaUrl: idLink("/app/maintenance", p.requestId, "operator", "/app/maintenance"),
    }, "es"),
    fr: (p) => compose({
      subject: `Nouvelle demande d'entretien : ${text(p.title, "un résident a besoin d'aide")}`,
      heading: "Nouvelle demande d'entretien",
      paragraphs: [
        `Un résident a signalé un problème${text(p.propertyName) ? ` à ${text(p.propertyName)}` : ""}. Elle vous est assignée.`,
        "Ouvrez la demande pour lire les détails, voir les photos et organiser les travaux.",
      ],
      details: requestDetails(p, "fr"),
      ctaLabel: "Ouvrir la demande",
      ctaUrl: idLink("/app/maintenance", p.requestId, "operator", "/app/maintenance"),
    }, "fr"),
  },

  maintenance_request_assigned: {
    en: (p) => compose({
      subject: `Maintenance request assigned to you: ${text(p.title, "open request")}`,
      heading: "A maintenance request is now yours",
      paragraphs: ["A teammate assigned this maintenance request to you. You are now the person the resident is waiting on."],
      details: requestDetails(p, "en"),
      ctaLabel: "Open the request",
      ctaUrl: idLink("/app/maintenance", p.requestId, "operator", "/app/maintenance"),
    }, "en"),
    es: (p) => compose({
      subject: `Solicitud de mantenimiento asignada a ti: ${text(p.title, "solicitud abierta")}`,
      heading: "Ahora tienes una solicitud de mantenimiento",
      paragraphs: ["Un compañero te asignó esta solicitud de mantenimiento. Ahora eres la persona que el residente está esperando."],
      details: requestDetails(p, "es"),
      ctaLabel: "Abrir la solicitud",
      ctaUrl: idLink("/app/maintenance", p.requestId, "operator", "/app/maintenance"),
    }, "es"),
    fr: (p) => compose({
      subject: `Demande d'entretien qui vous est assignée : ${text(p.title, "demande ouverte")}`,
      heading: "Une demande d'entretien vous est confiée",
      paragraphs: ["Un collègue vous a assigné cette demande d'entretien. C'est maintenant vous que le résident attend."],
      details: requestDetails(p, "fr"),
      ctaLabel: "Ouvrir la demande",
      ctaUrl: idLink("/app/maintenance", p.requestId, "operator", "/app/maintenance"),
    }, "fr"),
  },

  // To an outside vendor, who has no account: no link, because there is nowhere for it to go. The
  // message is the whole handoff, so it says who is asking and how to answer.
  work_order_vendor_assigned: {
    en: (p) => {
      const org = text(p.organizationName, "A property team");
      const window = visitWindow(p, "en");
      return compose({
        subject: `New job from ${org}${text(p.publicReference) ? `: ${text(p.publicReference)}` : ""}`,
        heading: "You have a new job",
        paragraphs: [
          `${org} assigned you a work order${text(p.propertyName) ? ` at ${text(p.propertyName)}` : ""}.`,
          ...(vendorScope(p) ? [`What needs doing: ${vendorScope(p)}`] : []),
          window ? `Planned visit: ${window}.` : "No visit time is set yet.",
          `To confirm the job or ask a question, contact ${org} directly. Replies to this address are not read.`,
        ],
        details: vendorJobDetails(p, "en"),
      }, "en");
    },
    es: (p) => {
      const org = text(p.organizationName, "Un equipo de administración");
      const window = visitWindow(p, "es");
      return compose({
        subject: `Nuevo trabajo de ${org}${text(p.publicReference) ? `: ${text(p.publicReference)}` : ""}`,
        heading: "Tienes un nuevo trabajo",
        paragraphs: [
          `${org} te asignó una orden de trabajo${text(p.propertyName) ? ` en ${text(p.propertyName)}` : ""}.`,
          ...(vendorScope(p) ? [`Qué hay que hacer: ${vendorScope(p)}`] : []),
          window ? `Visita prevista: ${window}.` : "Aún no hay hora de visita.",
          `Para confirmar el trabajo o hacer una pregunta, comunícate directamente con ${org}. Nadie lee las respuestas a esta dirección.`,
        ],
        details: vendorJobDetails(p, "es"),
      }, "es");
    },
    fr: (p) => {
      const org = text(p.organizationName, "Une équipe de gestion");
      const window = visitWindow(p, "fr");
      return compose({
        subject: `Nouveau travail de ${org}${text(p.publicReference) ? ` : ${text(p.publicReference)}` : ""}`,
        heading: "Vous avez un nouveau travail",
        paragraphs: [
          `${org} vous a confié un bon de travail${text(p.propertyName) ? ` à ${text(p.propertyName)}` : ""}.`,
          ...(vendorScope(p) ? [`Travaux à effectuer : ${vendorScope(p)}`] : []),
          window ? `Visite prévue : ${window}.` : "Aucune heure de visite n'est encore fixée.",
          `Pour confirmer le travail ou poser une question, contactez directement ${org}. Les réponses à cette adresse ne sont pas lues.`,
        ],
        details: vendorJobDetails(p, "fr"),
      }, "fr");
    },
  },

  maintenance_request_update: {
    en: (p) => {
      const ref = text(p.publicReference, "your request");
      const stage = text(p.stage);
      const window = visitWindow(p, "en");
      const note = residentNote(p);
      if (stage === "note" && note) {
        return compose({ subject: "A note from your property team about your repair", heading: "Note about your repair",
          paragraphs: [`Your property team added a note to ${ref}:`, note],
          ctaLabel: "View your request", ctaUrl: idLink("/maintenance", p.requestId, "resident", "/maintenance") }, "en");
      }
      if (stage === "scheduled" || stage === "rescheduled") {
        const moved = stage === "rescheduled";
        return compose({ subject: moved ? "Your repair visit has a new time" : "A repair visit is booked",
          heading: moved ? "New visit time" : "Visit booked",
          paragraphs: [window
            ? `${moved ? "The visit for" : "A visit for"} ${ref} ${moved ? "has moved to" : "is booked for"} ${window}.`
            : `${moved ? "The visit for" : "A visit for"} ${ref} ${moved ? "has a new time" : "is booked"}. Open the request to see when.`,
          "Your property team will tell you if anything changes."],
          ctaLabel: "View your request", ctaUrl: idLink("/maintenance", p.requestId, "resident", "/maintenance") }, "en");
      }
      const copy = stage === "completed"
        ? { subject: "Your maintenance request is complete", heading: "Work is complete",
          line: `The work on ${ref} has been marked complete. If the problem is not fixed, open the request and tell your property team.` }
        : stage === "closed"
          ? { subject: "Your maintenance request was closed", heading: "Request closed",
            line: `${ref} was closed. Open it to see the note from your property team, or send them a message if you still need help.` }
          : { subject: "Work is arranged for your maintenance request", heading: "Work is arranged",
            line: window ? `Your property team has arranged work for ${ref}. The first visit is booked for ${window}.`
              : `Your property team has arranged work for ${ref}. Visit times and updates will show on the request.` };
      return compose({ subject: copy.subject, heading: copy.heading,
        paragraphs: stage === "completed" && note ? [copy.line, "Your property team wrote:", note] : [copy.line],
        ctaLabel: "View your request", ctaUrl: idLink("/maintenance", p.requestId, "resident", "/maintenance") }, "en");
    },
    es: (p) => {
      const ref = text(p.publicReference, "tu solicitud");
      const stage = text(p.stage);
      const window = visitWindow(p, "es");
      const note = residentNote(p);
      if (stage === "note" && note) {
        return compose({ subject: "Una nota de tu administrador sobre tu reparación", heading: "Nota sobre tu reparación",
          paragraphs: [`Tu administrador agregó una nota a ${ref}:`, note],
          ctaLabel: "Ver tu solicitud", ctaUrl: idLink("/maintenance", p.requestId, "resident", "/maintenance") }, "es");
      }
      if (stage === "scheduled" || stage === "rescheduled") {
        const moved = stage === "rescheduled";
        return compose({ subject: moved ? "Tu visita de reparación cambió de horario" : "Se programó una visita de reparación",
          heading: moved ? "Nuevo horario de visita" : "Visita programada",
          paragraphs: [window
            ? `${moved ? "La visita para" : "Se programó una visita para"} ${ref} ${moved ? "se movió a" : "el"} ${window}.`
            : `${moved ? "La visita para" : "Se programó una visita para"} ${ref}${moved ? " tiene un nuevo horario" : ""}. Abre la solicitud para ver cuándo.`,
          "Tu administrador te avisará si algo cambia."],
          ctaLabel: "Ver tu solicitud", ctaUrl: idLink("/maintenance", p.requestId, "resident", "/maintenance") }, "es");
      }
      const copy = stage === "completed"
        ? { subject: "Tu solicitud de mantenimiento está terminada", heading: "El trabajo está terminado",
          line: `El trabajo de ${ref} se marcó como terminado. Si el problema sigue, abre la solicitud y avísale a tu administrador.` }
        : stage === "closed"
          ? { subject: "Tu solicitud de mantenimiento se cerró", heading: "Solicitud cerrada",
            line: `${ref} se cerró. Ábrela para ver la nota de tu administrador o envíale un mensaje si todavía necesitas ayuda.` }
          : { subject: "Se organizó el trabajo para tu solicitud", heading: "El trabajo está organizado",
            line: window ? `Tu administrador organizó el trabajo para ${ref}. La primera visita es el ${window}.`
              : `Tu administrador organizó el trabajo para ${ref}. Los horarios de visita y las novedades aparecerán en la solicitud.` };
      return compose({ subject: copy.subject, heading: copy.heading,
        paragraphs: stage === "completed" && note ? [copy.line, "Tu administrador escribió:", note] : [copy.line],
        ctaLabel: "Ver tu solicitud", ctaUrl: idLink("/maintenance", p.requestId, "resident", "/maintenance") }, "es");
    },
    fr: (p) => {
      const ref = text(p.publicReference, "votre demande");
      const stage = text(p.stage);
      const window = visitWindow(p, "fr");
      const note = residentNote(p);
      if (stage === "note" && note) {
        return compose({ subject: "Une note de votre gestionnaire sur votre réparation", heading: "Note sur votre réparation",
          paragraphs: [`Votre gestionnaire a ajouté une note à ${ref}:`, note],
          ctaLabel: "Voir votre demande", ctaUrl: idLink("/maintenance", p.requestId, "resident", "/maintenance") }, "fr");
      }
      if (stage === "scheduled" || stage === "rescheduled") {
        const moved = stage === "rescheduled";
        return compose({ subject: moved ? "Votre visite de réparation a changé d'heure" : "Une visite de réparation est prévue",
          heading: moved ? "Nouvelle heure de visite" : "Visite prévue",
          paragraphs: [window
            ? `${moved ? "La visite pour" : "Une visite pour"} ${ref} ${moved ? "est déplacée au" : "est prévue le"} ${window}.`
            : `${moved ? "La visite pour" : "Une visite pour"} ${ref} ${moved ? "a une nouvelle heure" : "est prévue"}. Ouvrez la demande pour voir quand.`,
          "Votre gestionnaire vous préviendra si quelque chose change."],
          ctaLabel: "Voir votre demande", ctaUrl: idLink("/maintenance", p.requestId, "resident", "/maintenance") }, "fr");
      }
      const copy = stage === "completed"
        ? { subject: "Votre demande d'entretien est terminée", heading: "Les travaux sont terminés",
          line: `Les travaux pour ${ref} sont marqués comme terminés. Si le problème persiste, ouvrez la demande et prévenez votre gestionnaire.` }
        : stage === "closed"
          ? { subject: "Votre demande d'entretien a été fermée", heading: "Demande fermée",
            line: `${ref} a été fermée. Ouvrez-la pour lire la note de votre gestionnaire, ou écrivez-lui si vous avez encore besoin d'aide.` }
          : { subject: "Des travaux sont prévus pour votre demande", heading: "Les travaux sont prévus",
            line: window ? `Votre gestionnaire a prévu des travaux pour ${ref}. La première visite est prévue le ${window}.`
              : `Votre gestionnaire a prévu des travaux pour ${ref}. Les heures de visite et les mises à jour apparaîtront sur la demande.` };
      return compose({ subject: copy.subject, heading: copy.heading,
        paragraphs: stage === "completed" && note ? [copy.line, "Votre gestionnaire a écrit :", note] : [copy.line],
        ctaLabel: "Voir votre demande", ctaUrl: idLink("/maintenance", p.requestId, "resident", "/maintenance") }, "fr");
    },
  },

  payment_receipt: {
    en: (p) => compose({
      subject: `Your receipt${money(p, "en") ? ` for ${money(p, "en")}` : ""}`,
      heading: "Payment received",
      paragraphs: [`We received your payment${money(p, "en") ? ` of ${money(p, "en")}` : ""}. Your receipt is ready in Crecy.`],
      details: details([[DETAIL_LABELS.en.reference, text(p.paymentReference)], [DETAIL_LABELS.en.amount, money(p, "en")]]),
      ctaLabel: "View your receipt",
      ctaUrl: idLink("/receipts", p.documentId, "resident", "/home"),
    }, "en"),
    es: (p) => compose({
      subject: `Tu recibo${money(p, "es") ? ` por ${money(p, "es")}` : ""}`,
      heading: "Pago recibido",
      paragraphs: [`Recibimos tu pago${money(p, "es") ? ` de ${money(p, "es")}` : ""}. Tu recibo ya está disponible en Crecy.`],
      details: details([[DETAIL_LABELS.es.reference, text(p.paymentReference)], [DETAIL_LABELS.es.amount, money(p, "es")]]),
      ctaLabel: "Ver tu recibo",
      ctaUrl: idLink("/receipts", p.documentId, "resident", "/home"),
    }, "es"),
    fr: (p) => compose({
      subject: `Votre reçu${money(p, "fr") ? ` de ${money(p, "fr")}` : ""}`,
      heading: "Paiement reçu",
      paragraphs: [`Nous avons reçu votre paiement${money(p, "fr") ? ` de ${money(p, "fr")}` : ""}. Votre reçu est disponible dans Crecy.`],
      details: details([[DETAIL_LABELS.fr.reference, text(p.paymentReference)], [DETAIL_LABELS.fr.amount, money(p, "fr")]]),
      ctaLabel: "Voir votre reçu",
      ctaUrl: idLink("/receipts", p.documentId, "resident", "/home"),
    }, "fr"),
  },

  payment_failed: {
    en: (p) => compose({
      subject: "A payment did not go through",
      heading: "Payment not completed",
      paragraphs: [`Your payment${money(p, "en") ? ` of ${money(p, "en")}` : ""} did not go through, so that amount is still on your balance. Your bank or card issuer can tell you why.`],
      details: details([[DETAIL_LABELS.en.reference, text(p.paymentReference)]]),
      ctaLabel: "View your balance",
      ctaUrl: link("/home", "resident"),
    }, "en"),
    es: (p) => compose({
      subject: "Un pago no se completó",
      heading: "Pago no completado",
      paragraphs: [`Tu pago${money(p, "es") ? ` de ${money(p, "es")}` : ""} no se completó, así que ese monto sigue en tu saldo. Tu banco o el emisor de tu tarjeta puede decirte por qué.`],
      details: details([[DETAIL_LABELS.es.reference, text(p.paymentReference)]]),
      ctaLabel: "Ver tu saldo",
      ctaUrl: link("/home", "resident"),
    }, "es"),
    fr: (p) => compose({
      subject: "Un paiement n'a pas abouti",
      heading: "Paiement non abouti",
      paragraphs: [`Votre paiement${money(p, "fr") ? ` de ${money(p, "fr")}` : ""} n'a pas abouti : ce montant reste donc à votre solde. Votre banque ou l'émetteur de votre carte peut vous en donner la raison.`],
      details: details([[DETAIL_LABELS.fr.reference, text(p.paymentReference)]]),
      ctaLabel: "Voir votre solde",
      ctaUrl: link("/home", "resident"),
    }, "fr"),
  },

  payment_due: {
    en: (p) => compose({
      subject: `Rent${money(p, "en") ? ` of ${money(p, "en")}` : ""} is due${day(p.dueDate, "en") ? ` ${day(p.dueDate, "en")}` : ""}`,
      heading: "Rent is due",
      paragraphs: [`Your rent${money(p, "en") ? ` of ${money(p, "en")}` : ""} is due${day(p.dueDate, "en") ? ` on ${day(p.dueDate, "en")}` : ""}. Your balance and payment options are in Crecy.`],
      details: details([[DETAIL_LABELS.en.amount, money(p, "en")], [DETAIL_LABELS.en.due, day(p.dueDate, "en")]]),
      ctaLabel: "View your balance",
      ctaUrl: link("/home", "resident"),
    }, "en"),
    es: (p) => compose({
      subject: `Tu renta${money(p, "es") ? ` de ${money(p, "es")}` : ""} vence${day(p.dueDate, "es") ? ` el ${day(p.dueDate, "es")}` : ""}`,
      heading: "Tu renta vence",
      paragraphs: [`Tu renta${money(p, "es") ? ` de ${money(p, "es")}` : ""} vence${day(p.dueDate, "es") ? ` el ${day(p.dueDate, "es")}` : ""}. Tu saldo y las formas de pago están en Crecy.`],
      details: details([[DETAIL_LABELS.es.amount, money(p, "es")], [DETAIL_LABELS.es.due, day(p.dueDate, "es")]]),
      ctaLabel: "Ver tu saldo",
      ctaUrl: link("/home", "resident"),
    }, "es"),
    fr: (p) => compose({
      subject: `Votre loyer${money(p, "fr") ? ` de ${money(p, "fr")}` : ""} est dû${day(p.dueDate, "fr") ? ` le ${day(p.dueDate, "fr")}` : ""}`,
      heading: "Votre loyer est dû",
      paragraphs: [`Votre loyer${money(p, "fr") ? ` de ${money(p, "fr")}` : ""} est dû${day(p.dueDate, "fr") ? ` le ${day(p.dueDate, "fr")}` : ""}. Votre solde et les modes de paiement sont dans Crecy.`],
      details: details([[DETAIL_LABELS.fr.amount, money(p, "fr")], [DETAIL_LABELS.fr.due, day(p.dueDate, "fr")]]),
      ctaLabel: "Voir votre solde",
      ctaUrl: link("/home", "resident"),
    }, "fr"),
  },

  // Anything other than rent: a late fee, a utility, damages. The description is the operator's own words.
  payment_charge_added: {
    en: (p) => compose({
      subject: `A new charge${money(p, "en") ? ` of ${money(p, "en")}` : ""} was added to your account`,
      heading: "A new charge was added",
      paragraphs: [`Your property team added a charge${text(p.description) ? ` for ${text(p.description)}` : ""}${money(p, "en") ? ` of ${money(p, "en")}` : ""}${day(p.dueDate, "en") ? `, due ${day(p.dueDate, "en")}` : ""}. Your balance and payment options are in Crecy.`],
      details: details([[DETAIL_LABELS.en.item, text(p.description)], [DETAIL_LABELS.en.amount, money(p, "en")], [DETAIL_LABELS.en.due, day(p.dueDate, "en")]]),
      ctaLabel: "View your balance",
      ctaUrl: link("/home", "resident"),
    }, "en"),
    es: (p) => compose({
      subject: `Se agregó un cargo${money(p, "es") ? ` de ${money(p, "es")}` : ""} a tu cuenta`,
      heading: "Se agregó un cargo nuevo",
      paragraphs: [`Tu equipo de administración agregó un cargo${text(p.description) ? ` por ${text(p.description)}` : ""}${money(p, "es") ? ` de ${money(p, "es")}` : ""}${day(p.dueDate, "es") ? `, con vencimiento el ${day(p.dueDate, "es")}` : ""}. Tu saldo y las formas de pago están en Crecy.`],
      details: details([[DETAIL_LABELS.es.item, text(p.description)], [DETAIL_LABELS.es.amount, money(p, "es")], [DETAIL_LABELS.es.due, day(p.dueDate, "es")]]),
      ctaLabel: "Ver tu saldo",
      ctaUrl: link("/home", "resident"),
    }, "es"),
    fr: (p) => compose({
      subject: `Un nouveau frais${money(p, "fr") ? ` de ${money(p, "fr")}` : ""} a été ajouté à votre compte`,
      heading: "Un nouveau frais a été ajouté",
      paragraphs: [`Votre équipe de gestion a ajouté un frais${text(p.description) ? ` pour « ${text(p.description)} »` : ""}${money(p, "fr") ? ` de ${money(p, "fr")}` : ""}${day(p.dueDate, "fr") ? `, dû le ${day(p.dueDate, "fr")}` : ""}. Votre solde et les modes de paiement sont dans Crecy.`],
      details: details([[DETAIL_LABELS.fr.item, text(p.description)], [DETAIL_LABELS.fr.amount, money(p, "fr")], [DETAIL_LABELS.fr.due, day(p.dueDate, "fr")]]),
      ctaLabel: "Voir votre solde",
      ctaUrl: link("/home", "resident"),
    }, "fr"),
  },

  deposit_final_statement: {
    en: (p) => compose({
      subject: `Your final statement${homeLabel(p, "en") ? ` for ${homeLabel(p, "en")}` : ""}`,
      heading: "Your move-out statement is ready",
      paragraphs: [`Your property team issued the final statement${homeLabel(p, "en") ? ` for ${homeLabel(p, "en")}` : ""}. It lists your security deposit, anything kept from it and why, any refund, and any balance left on your account.`],
      details: details([[DETAIL_LABELS.en.property, homeLabel(p, "en")], ["Moved out", day(p.movedOutOn, "en")]]),
      ctaLabel: "View your statement",
      ctaUrl: link("/home/move-out", "resident"),
    }, "en"),
    es: (p) => compose({
      subject: `Tu estado de cuenta final${homeLabel(p, "es") ? ` de ${homeLabel(p, "es")}` : ""}`,
      heading: "Tu estado de cuenta de salida está listo",
      paragraphs: [`El equipo de tu propiedad emitió el estado de cuenta final${homeLabel(p, "es") ? ` de ${homeLabel(p, "es")}` : ""}. Incluye tu depósito de garantía, lo que se retuvo y por qué, cualquier reembolso y cualquier saldo pendiente en tu cuenta.`],
      details: details([[DETAIL_LABELS.es.property, homeLabel(p, "es")], ["Fecha de salida", day(p.movedOutOn, "es")]]),
      ctaLabel: "Ver tu estado de cuenta",
      ctaUrl: link("/home/move-out", "resident"),
    }, "es"),
    fr: (p) => compose({
      subject: `Votre relevé final${homeLabel(p, "fr") ? ` pour ${homeLabel(p, "fr")}` : ""}`,
      heading: "Votre relevé de départ est prêt",
      paragraphs: [`Votre équipe de gestion a émis le relevé final${homeLabel(p, "fr") ? ` pour ${homeLabel(p, "fr")}` : ""}. Il indique votre dépôt de garantie, les montants retenus et pourquoi, tout remboursement et tout solde restant à votre compte.`],
      details: details([[DETAIL_LABELS.fr.property, homeLabel(p, "fr")], ["Date de départ", day(p.movedOutOn, "fr")]]),
      ctaLabel: "Voir votre relevé",
      ctaUrl: link("/home/move-out", "resident"),
    }, "fr"),
  },
  deposit_return_due: {
    en: (p) => compose({
      subject: `Deposit statement due ${p.stage === "due" ? "now" : day(p.dueOn, "en")}: ${[text(p.householdName), homeLabel(p, "en")].filter(Boolean).join(", ")}`,
      heading: p.stage === "due" ? "A deposit deadline has arrived" : "A deposit deadline is coming up",
      paragraphs: [`You recorded the move-out${text(p.householdName) ? ` for ${text(p.householdName)}` : ""}${homeLabel(p, "en") ? ` at ${homeLabel(p, "en")}` : ""}. Under this property's rule, the deposit refund or itemized statement is due ${day(p.dueOn, "en") || "soon"}. Issue the final statement from the move-out page once deductions and refunds are recorded.`],
      details: details([[DETAIL_LABELS.en.property, homeLabel(p, "en")], [DETAIL_LABELS.en.due, day(p.dueOn, "en")]]),
      ctaLabel: "Open the move-out",
      ctaUrl: moveOutLink(p),
    }, "en"),
    es: (p) => compose({
      subject: `Estado de depósito ${p.stage === "due" ? "vencido hoy" : `con vencimiento el ${day(p.dueOn, "es")}`}: ${[text(p.householdName), homeLabel(p, "es")].filter(Boolean).join(", ")}`,
      heading: p.stage === "due" ? "Llegó un plazo de depósito" : "Se acerca un plazo de depósito",
      paragraphs: [`Registraste la salida${text(p.householdName) ? ` de ${text(p.householdName)}` : ""}${homeLabel(p, "es") ? ` en ${homeLabel(p, "es")}` : ""}. Según la regla de esta propiedad, el reembolso del depósito o el estado detallado vence el ${day(p.dueOn, "es") || "pronto"}. Emite el estado de cuenta final desde la página de salida cuando registres las deducciones y los reembolsos.`],
      details: details([[DETAIL_LABELS.es.property, homeLabel(p, "es")], [DETAIL_LABELS.es.due, day(p.dueOn, "es")]]),
      ctaLabel: "Abrir la salida",
      ctaUrl: moveOutLink(p),
    }, "es"),
    fr: (p) => compose({
      subject: `Relevé de dépôt ${p.stage === "due" ? "dû maintenant" : `dû le ${day(p.dueOn, "fr")}`} : ${[text(p.householdName), homeLabel(p, "fr")].filter(Boolean).join(", ")}`,
      heading: p.stage === "due" ? "Un délai de dépôt est arrivé" : "Un délai de dépôt approche",
      paragraphs: [`Vous avez enregistré le départ${text(p.householdName) ? ` de ${text(p.householdName)}` : ""}${homeLabel(p, "fr") ? ` à ${homeLabel(p, "fr")}` : ""}. Selon la règle de cette propriété, le remboursement du dépôt ou le relevé détaillé est dû le ${day(p.dueOn, "fr") || "bientôt"}. Émettez le relevé final depuis la page de départ une fois les retenues et remboursements enregistrés.`],
      details: details([[DETAIL_LABELS.fr.property, homeLabel(p, "fr")], [DETAIL_LABELS.fr.due, day(p.dueOn, "fr")]]),
      ctaLabel: "Ouvrir le départ",
      ctaUrl: moveOutLink(p),
    }, "fr"),
  },
  payment_overdue: {
    en: (p) => compose({
      subject: `Rent is past due${money(p, "en") ? `: ${money(p, "en")} outstanding` : ""}`,
      heading: "Rent is past due",
      paragraphs: [
        `Rent that was due${day(p.dueDate, "en") ? ` on ${day(p.dueDate, "en")}` : ""} still shows${money(p, "en") ? ` ${money(p, "en")}` : " an amount"} outstanding.`,
        "If you have already sent it, you can ignore this message. If you need more time, talk to your property team.",
      ],
      details: details([[DETAIL_LABELS.en.amount, money(p, "en")], [DETAIL_LABELS.en.due, day(p.dueDate, "en")]]),
      ctaLabel: "View your balance",
      ctaUrl: link("/home", "resident"),
    }, "en"),
    es: (p) => compose({
      subject: `Tu renta está vencida${money(p, "es") ? `: ${money(p, "es")} pendiente` : ""}`,
      heading: "Tu renta está vencida",
      paragraphs: [
        `La renta que vencía${day(p.dueDate, "es") ? ` el ${day(p.dueDate, "es")}` : ""} todavía tiene${money(p, "es") ? ` ${money(p, "es")}` : " un monto"} pendiente.`,
        "Si ya lo enviaste, puedes ignorar este mensaje. Si necesitas más tiempo, habla con tu administrador.",
      ],
      details: details([[DETAIL_LABELS.es.amount, money(p, "es")], [DETAIL_LABELS.es.due, day(p.dueDate, "es")]]),
      ctaLabel: "Ver tu saldo",
      ctaUrl: link("/home", "resident"),
    }, "es"),
    fr: (p) => compose({
      subject: `Votre loyer est en retard${money(p, "fr") ? ` : ${money(p, "fr")} à régler` : ""}`,
      heading: "Votre loyer est en retard",
      paragraphs: [
        `Le loyer dû${day(p.dueDate, "fr") ? ` le ${day(p.dueDate, "fr")}` : ""} affiche encore${money(p, "fr") ? ` ${money(p, "fr")}` : " un montant"} à régler.`,
        "Si vous l'avez déjà envoyé, ignorez ce message. Si vous avez besoin de plus de temps, parlez-en à votre gestionnaire.",
      ],
      details: details([[DETAIL_LABELS.fr.amount, money(p, "fr")], [DETAIL_LABELS.fr.due, day(p.dueDate, "fr")]]),
      ctaLabel: "Voir votre solde",
      ctaUrl: link("/home", "resident"),
    }, "fr"),
  },

  owner_approval_requested: {
    en: (p) => compose({
      subject: `Approval needed${text(p.propertyName) ? ` for ${text(p.propertyName)}` : ""}`,
      heading: "Your approval is needed",
      paragraphs: [`Your property manager is asking you to approve ${text(p.approvalType) === "work_order_estimate" ? "a repair estimate" : "a repair cost"}${money(p, "en") ? ` of ${money(p, "en")}` : ""}${text(p.propertyName) ? ` at ${text(p.propertyName)}` : ""}. The work waits for your answer.`],
      details: details([[DETAIL_LABELS.en.property, text(p.propertyName)], [DETAIL_LABELS.en.amount, money(p, "en")]]),
      ctaLabel: "Review the request",
      ctaUrl: idLink("/owner/approvals", p.approvalId, "owner", "/owner"),
    }, "en"),
    es: (p) => compose({
      subject: `Se necesita tu aprobación${text(p.propertyName) ? ` para ${text(p.propertyName)}` : ""}`,
      heading: "Se necesita tu aprobación",
      paragraphs: [`Tu administrador te pide aprobar ${text(p.approvalType) === "work_order_estimate" ? "un presupuesto de reparación" : "un costo de reparación"}${money(p, "es") ? ` de ${money(p, "es")}` : ""}${text(p.propertyName) ? ` en ${text(p.propertyName)}` : ""}. El trabajo espera tu respuesta.`],
      details: details([[DETAIL_LABELS.es.property, text(p.propertyName)], [DETAIL_LABELS.es.amount, money(p, "es")]]),
      ctaLabel: "Revisar la solicitud",
      ctaUrl: idLink("/owner/approvals", p.approvalId, "owner", "/owner"),
    }, "es"),
    fr: (p) => compose({
      subject: `Approbation requise${text(p.propertyName) ? ` pour ${text(p.propertyName)}` : ""}`,
      heading: "Votre approbation est requise",
      paragraphs: [`Votre gestionnaire vous demande d'approuver ${text(p.approvalType) === "work_order_estimate" ? "une estimation de réparation" : "un coût de réparation"}${money(p, "fr") ? ` de ${money(p, "fr")}` : ""}${text(p.propertyName) ? ` pour ${text(p.propertyName)}` : ""}. Les travaux attendent votre réponse.`],
      details: details([[DETAIL_LABELS.fr.property, text(p.propertyName)], [DETAIL_LABELS.fr.amount, money(p, "fr")]]),
      ctaLabel: "Examiner la demande",
      ctaUrl: idLink("/owner/approvals", p.approvalId, "owner", "/owner"),
    }, "fr"),
  },

  owner_statement_ready: {
    en: (p) => compose({
      subject: `Your owner statement${text(p.propertyName) ? ` for ${text(p.propertyName)}` : ""} is ready`,
      heading: "Your statement is ready",
      paragraphs: ["Your property manager finalized your owner statement. It shows the income, expenses and amount owed to you for the period."],
      details: details([[DETAIL_LABELS.en.property, text(p.propertyName)],
        [DETAIL_LABELS.en.period, [day(p.periodStart, "en"), day(p.periodEnd, "en")].filter(Boolean).join(" – ")]]),
      ctaLabel: "View the statement",
      ctaUrl: idLink("/owner/statements", p.snapshotId, "owner", "/owner/statements"),
    }, "en"),
    es: (p) => compose({
      subject: `Tu estado de cuenta${text(p.propertyName) ? ` de ${text(p.propertyName)}` : ""} está listo`,
      heading: "Tu estado de cuenta está listo",
      paragraphs: ["Tu administrador finalizó tu estado de cuenta. Muestra los ingresos, los gastos y el monto que se te debe en el periodo."],
      details: details([[DETAIL_LABELS.es.property, text(p.propertyName)],
        [DETAIL_LABELS.es.period, [day(p.periodStart, "es"), day(p.periodEnd, "es")].filter(Boolean).join(" – ")]]),
      ctaLabel: "Ver el estado de cuenta",
      ctaUrl: idLink("/owner/statements", p.snapshotId, "owner", "/owner/statements"),
    }, "es"),
    fr: (p) => compose({
      subject: `Votre relevé de propriétaire${text(p.propertyName) ? ` pour ${text(p.propertyName)}` : ""} est prêt`,
      heading: "Votre relevé est prêt",
      paragraphs: ["Votre gestionnaire a finalisé votre relevé de propriétaire. Il présente les revenus, les dépenses et le montant qui vous est dû pour la période."],
      details: details([[DETAIL_LABELS.fr.property, text(p.propertyName)],
        [DETAIL_LABELS.fr.period, [day(p.periodStart, "fr"), day(p.periodEnd, "fr")].filter(Boolean).join(" – ")]]),
      ctaLabel: "Voir le relevé",
      ctaUrl: idLink("/owner/statements", p.snapshotId, "owner", "/owner/statements"),
    }, "fr"),
  },

  owner_remittance_recorded: {
    en: (p) => compose({
      subject: `A distribution${money(p, "en") ? ` of ${money(p, "en")}` : ""} was recorded`,
      heading: "Distribution recorded",
      paragraphs: [`Your property manager recorded a distribution to you${money(p, "en") ? ` of ${money(p, "en")}` : ""}${text(p.propertyName) ? ` for ${text(p.propertyName)}` : ""}. Allow your bank's usual time for the money to arrive.`],
      details: details([[DETAIL_LABELS.en.property, text(p.propertyName)], [DETAIL_LABELS.en.amount, money(p, "en")]]),
      ctaLabel: "View distributions",
      ctaUrl: link("/owner/distributions", "owner"),
    }, "en"),
    es: (p) => compose({
      subject: `Se registró una distribución${money(p, "es") ? ` de ${money(p, "es")}` : ""}`,
      heading: "Distribución registrada",
      paragraphs: [`Tu administrador registró una distribución para ti${money(p, "es") ? ` de ${money(p, "es")}` : ""}${text(p.propertyName) ? ` de ${text(p.propertyName)}` : ""}. El dinero llega en el tiempo habitual de tu banco.`],
      details: details([[DETAIL_LABELS.es.property, text(p.propertyName)], [DETAIL_LABELS.es.amount, money(p, "es")]]),
      ctaLabel: "Ver distribuciones",
      ctaUrl: link("/owner/distributions", "owner"),
    }, "es"),
    fr: (p) => compose({
      subject: `Une distribution${money(p, "fr") ? ` de ${money(p, "fr")}` : ""} a été enregistrée`,
      heading: "Distribution enregistrée",
      paragraphs: [`Votre gestionnaire a enregistré une distribution en votre faveur${money(p, "fr") ? ` de ${money(p, "fr")}` : ""}${text(p.propertyName) ? ` pour ${text(p.propertyName)}` : ""}. Comptez le délai habituel de votre banque.`],
      details: details([[DETAIL_LABELS.fr.property, text(p.propertyName)], [DETAIL_LABELS.fr.amount, money(p, "fr")]]),
      ctaLabel: "Voir les distributions",
      ctaUrl: link("/owner/distributions", "owner"),
    }, "fr"),
  },
};


const TEMPLATES: Record<string, Record<NotificationLanguage, TemplateBuilder>> = {
  ...OPERATIONAL_TEMPLATES,
  rental_application_verification: {
    en: (p) => compose({
      subject: "Verify your rental application",
      heading: "Verify your email",
      paragraphs: ["Verify this email address to share your rental application with the landlord. Verification does not approve your application."],
      ctaLabel: "Verify my application", ctaUrl: applicationVerificationLink(p),
      details: applicationReferenceDetails(p, "Application reference"),
      securityNote: "This link expires in 60 minutes. Ignore it if you did not apply.",
    }, "en"),
    es: (p) => compose({
      subject: "Verifica tu solicitud de alquiler",
      heading: "Verifica tu correo electrónico",
      paragraphs: ["Verifica tu correo para enviar tu solicitud al propietario. Esta verificación no aprueba tu solicitud."],
      ctaLabel: "Verificar mi solicitud", ctaUrl: applicationVerificationLink(p),
      details: applicationReferenceDetails(p, "Referencia de la solicitud"),
      securityNote: "Este enlace vence en 60 minutos. Si no solicitaste el alquiler, ignóralo.",
    }, "es"),
    fr: (p) => compose({
      subject: "Vérifiez votre candidature de location",
      heading: "Vérifiez votre adresse e-mail",
      paragraphs: ["Vérifiez cette adresse pour envoyer votre candidature au propriétaire. Cela ne constitue pas une approbation."],
      ctaLabel: "Vérifier ma candidature", ctaUrl: applicationVerificationLink(p),
      details: applicationReferenceDetails(p, "Référence de la candidature"),
      securityNote: "Ce lien expire dans 60 minutes. Si ce n'était pas vous, ignorez cet e-mail.",
    }, "fr"),
  },
  rental_application_recovery: {
    en: (p) => compose({
      subject: "Recover access to your rental application",
      heading: "Recover application access",
      paragraphs: ["Open the link in the browser you want to use. Confirming it replaces access from the previous browser."],
      ctaLabel: "Recover application access", ctaUrl: applicationVerificationLink(p, "recovery"),
      details: applicationReferenceDetails(p, "Application reference"),
      securityNote: "This one-time link expires 30 minutes after the request. If you did not request it, ignore this email.",
    }, "en"),
    es: (p) => compose({
      subject: "Recupera el acceso a tu solicitud de alquiler",
      heading: "Recupera el acceso a tu solicitud",
      paragraphs: ["Abre el enlace en el navegador que quieras usar. Al confirmarlo, se reemplazará el acceso del navegador anterior."],
      ctaLabel: "Recuperar el acceso", ctaUrl: applicationVerificationLink(p, "recovery"),
      details: applicationReferenceDetails(p, "Referencia de la solicitud"),
      securityNote: "Este enlace de un solo uso vence 30 minutos después de la solicitud. Si no lo solicitaste, ignora este correo.",
    }, "es"),
    fr: (p) => compose({
      subject: "Récupérez l’accès à votre candidature de location",
      heading: "Récupérez l’accès à votre candidature",
      paragraphs: ["Ouvrez le lien dans le navigateur que vous comptez utiliser. La confirmation remplacera l’accès depuis l’ancien navigateur."],
      ctaLabel: "Récupérer l’accès", ctaUrl: applicationVerificationLink(p, "recovery"),
      details: applicationReferenceDetails(p, "Référence de la candidature"),
      securityNote: "Ce lien à usage unique expire 30 minutes après la demande. Si vous ne l’avez pas demandé, ignorez cet e-mail.",
    }, "fr"),
  },
  rental_tour_verification: {
    en: (p) => compose({
      subject: `Verify your tour request for ${text(p.listingTitle, "this rental")}`,
      heading: "Verify your email before your tour request is shared",
      paragraphs: [
        `Crecy received preferred tour times for ${text(p.listingTitle, "this rental")}.`,
        "Verify this email address to share those times with the landlord. Verification does not confirm a tour or reserve the rental.",
      ],
      ctaLabel: "Verify my email",
      ctaUrl: tourVerificationLink(p),
      securityNote: "This link expires in 60 minutes. If you did not request this tour, ignore this message.",
    }, "en"),
    es: (p) => compose({
      subject: `Verifica tu solicitud de visita para ${text(p.listingTitle, "este alquiler")}`,
      heading: "Verifica tu correo antes de enviar tu solicitud de visita",
      paragraphs: [
        `Crecy recibió horarios preferidos para visitar ${text(p.listingTitle, "este alquiler")}.`,
        "Verifica este correo para compartir esos horarios con el propietario. La verificación no confirma una visita ni reserva el alquiler.",
      ],
      ctaLabel: "Verificar mi correo",
      ctaUrl: tourVerificationLink(p),
      securityNote: "Este enlace vence en 60 minutos. Si no solicitaste esta visita, ignora este mensaje.",
    }, "es"),
    fr: (p) => compose({
      subject: `Vérifiez votre demande de visite pour ${text(p.listingTitle, "cette location")}`,
      heading: "Vérifiez votre adresse e-mail avant l'envoi de la demande",
      paragraphs: [
        `Crecy a reçu vos horaires préférés pour visiter ${text(p.listingTitle, "cette location")}.`,
        "Vérifiez cette adresse pour partager ces horaires avec le propriétaire. La vérification ne confirme pas une visite et ne réserve pas le logement.",
      ],
      ctaLabel: "Vérifier mon e-mail",
      ctaUrl: tourVerificationLink(p),
      securityNote: "Ce lien expire dans 60 minutes. Si vous n'avez pas demandé cette visite, ignorez ce message.",
    }, "fr"),
  },

  rental_tour_confirmed: {
    en: (p) => compose({
      subject: `Your tour is confirmed for ${text(p.listingTitle, "this rental")}`,
      heading: "Your rental tour is confirmed",
      paragraphs: [
        `The landlord confirmed a 30-minute tour for ${text(p.listingTitle, "this rental")}.`,
        "This confirmation schedules the visit only. It does not reserve the rental or approve an application.",
      ],
      details: [
        { label: "Time", value: formatZonedDateTime(p.confirmedStartAt, p.timeZone, "en") || "See the landlord's confirmation" },
        { label: "Meeting location", value: text(p.meetingLocation, "Contact the landlord") },
      ],
      ctaLabel: "Ask to change the tour",
      ctaUrl: tourConversationLink(p.tourReference),
    }, "en"),
    es: (p) => compose({
      subject: `Tu visita está confirmada para ${text(p.listingTitle, "este alquiler")}`,
      heading: "Tu visita está confirmada",
      paragraphs: [
        `El propietario confirmó una visita de 30 minutos para ${text(p.listingTitle, "este alquiler")}.`,
        "Esta confirmación solo programa la visita. No reserva el alquiler ni aprueba una solicitud.",
      ],
      details: [
        { label: "Hora", value: formatZonedDateTime(p.confirmedStartAt, p.timeZone, "es") || "Consulta la confirmación del propietario" },
        { label: "Lugar de encuentro", value: text(p.meetingLocation, "Contacta al propietario") },
      ],
      ctaLabel: "Solicitar un cambio de visita",
      ctaUrl: tourConversationLink(p.tourReference),
    }, "es"),
    fr: (p) => compose({
      subject: `Votre visite est confirmée pour ${text(p.listingTitle, "cette location")}`,
      heading: "Votre visite est confirmée",
      paragraphs: [
        `Le propriétaire a confirmé une visite de 30 minutes pour ${text(p.listingTitle, "cette location")}.`,
        "Cette confirmation planifie uniquement la visite. Elle ne réserve pas le logement et n'approuve aucune demande.",
      ],
      details: [
        { label: "Heure", value: formatZonedDateTime(p.confirmedStartAt, p.timeZone, "fr") || "Consultez la confirmation du propriétaire" },
        { label: "Lieu de rendez-vous", value: text(p.meetingLocation, "Contactez le propriétaire") },
      ],
      ctaLabel: "Demander un changement de visite",
      ctaUrl: tourConversationLink(p.tourReference),
    }, "fr"),
  },

  rental_inquiry_verification: {
    en: (p) => compose({
      subject: "Confirm your rental inquiry",
      heading: "Confirm your rental inquiry",
      paragraphs: [
        "Verify your email to share your question with the landlord.",
        `You sent a question about ${text(p.listingTitle, "this rental")}. On the next page, select “Verify my email” to send it. Verification does not reserve the rental or approve an application.`,
      ],
      ctaLabel: "Verify my email",
      ctaUrl: inquiryVerificationLink(p),
      securityNote: "This link expires in 60 minutes. If you did not send this question, ignore this message.",
    }, "en"),
    es: (p) => compose({
      subject: "Confirma tu consulta sobre el alquiler",
      heading: "Confirma tu consulta sobre el alquiler",
      paragraphs: [
        "Verifica tu correo para compartir tu pregunta con el propietario.",
        `Enviaste una pregunta sobre ${text(p.listingTitle, "este alquiler")}. Confirma tu correo en la página que se abre. La verificación no reserva el alquiler ni aprueba una solicitud.`,
      ],
      ctaLabel: "Verificar mi correo",
      ctaUrl: inquiryVerificationLink(p),
      securityNote: "Este enlace vence en 60 minutos. Si no enviaste esta pregunta, ignora este mensaje.",
    }, "es"),
    fr: (p) => compose({
      subject: "Confirmez votre question sur la location",
      heading: "Confirmez votre question sur la location",
      paragraphs: [
        "Vérifiez votre adresse courriel pour transmettre votre question au propriétaire.",
        `Vous avez posé une question sur ${text(p.listingTitle, "cette location")}. Confirmez votre adresse courriel sur la page qui s’ouvre. La vérification ne réserve pas le logement et n’approuve aucune demande.`,
      ],
      ctaLabel: "Vérifier mon adresse courriel",
      ctaUrl: inquiryVerificationLink(p),
      securityNote: "Ce lien expire dans 60 minutes. Si vous n’avez pas envoyé cette question, ignorez ce message.",
    }, "fr"),
  },

  message_rental_inquiry_received: {
    en: (p) => compose({
      subject: "New rental inquiry",
      heading: "You received a new rental inquiry",
      paragraphs: [
        "A prospective renter verified their email and sent you a question.",
        "Open the inquiry in your Crecy dashboard to read the full question and reply by email.",
      ],
      details: inquirySummary(p, "en"),
      ctaLabel: "Open in Crecy dashboard",
      ctaUrl: inquiryWorkspaceLink(p),
    }, "en"),
    es: (p) => compose({
      subject: "Nueva consulta sobre tu alquiler",
      heading: "Recibiste una nueva consulta",
      paragraphs: [
        "Una persona interesada verificó su correo y te envió una pregunta.",
        "Abre la consulta en tu panel de Crecy para leer la pregunta completa y responder por correo.",
      ],
      details: inquirySummary(p, "es"),
      ctaLabel: "Abrir en el panel de Crecy",
      ctaUrl: inquiryWorkspaceLink(p),
    }, "es"),
    fr: (p) => compose({
      subject: "Nouvelle question sur votre location",
      heading: "Vous avez reçu une nouvelle question",
      paragraphs: [
        "Une personne intéressée a vérifié son courriel et vous a envoyé une question.",
        "Ouvrez la demande dans votre tableau de bord Crecy pour lire la question complète et répondre par courriel.",
      ],
      details: inquirySummary(p, "fr"),
      ctaLabel: "Ouvrir dans le tableau de bord Crecy",
      ctaUrl: inquiryWorkspaceLink(p),
    }, "fr"),
  },

  staff_invitation: {
    en: (p) => {
      const org = text(p.organizationName, ORG_FALLBACK.en);
      return compose({
        subject: `${org} invited you to join their team on Crecy`,
        heading: `You have been invited to ${org}`,
        paragraphs: [
          `${org} uses Crecy to run its properties, and has invited you to join the team. Opening the link below signs you in and accepts the invitation.`,
          ...(p.mfaRequired === true ? ["This role requires two-factor authentication. You will be asked to set it up after you sign in."] : []),
        ],
        details: invitationDetails(p, "en", { organization: org, withRole: true }),
        ctaLabel: "Accept the invitation",
        ctaUrl: invitationCta(p, "/settings/team/accept", "operator"),
        securityNote: `${EMAIL_CHROME.en.invitationLinkExpiry} ${EMAIL_CHROME.en.ignoreIfUnexpected}`,
      }, "en");
    },
    es: (p) => {
      const org = text(p.organizationName, ORG_FALLBACK.es);
      return compose({
        subject: `${org} te invitó a unirte a su equipo en Crecy`,
        heading: `Te invitaron a ${org}`,
        paragraphs: [
          `${org} usa Crecy para administrar sus propiedades y te invitó a unirte al equipo. Abre el enlace para iniciar sesión y después acepta la invitación.`,
          ...(p.mfaRequired === true ? ["Este rol requiere autenticación de dos factores."] : []),
        ],
        details: invitationDetails(p, "es", { organization: org, withRole: true }),
        ctaLabel: "Aceptar la invitación",
        ctaUrl: invitationCta(p, "/settings/team/accept", "operator", "es-MX"),
        securityNote: `${EMAIL_CHROME.es.invitationLinkExpiry} ${EMAIL_CHROME.es.ignoreIfUnexpected}`,
      }, "es");
    },
    fr: (p) => {
      const org = text(p.organizationName, ORG_FALLBACK.fr);
      return compose({
        subject: `${org} vous invite à rejoindre son équipe sur Crecy`,
        heading: `Vous avez été invité à rejoindre ${org}`,
        paragraphs: [
          `${org} utilise Crecy pour gérer ses biens et vous invite à rejoindre l'équipe. En ouvrant le lien ci-dessous, vous vous connectez et acceptez l'invitation.`,
          ...(p.mfaRequired === true ? ["Ce rôle exige l'authentification à deux facteurs. Il vous sera demandé de la configurer après connexion."] : []),
        ],
        details: invitationDetails(p, "fr", { organization: org, withRole: true }),
        ctaLabel: "Accepter l'invitation",
        ctaUrl: invitationCta(p, "/settings/team/accept", "operator"),
        securityNote: `${EMAIL_CHROME.fr.invitationLinkExpiry} ${EMAIL_CHROME.fr.ignoreIfUnexpected}`,
      }, "fr");
    },
  },

  resident_invitation: {
    // Deliberately no promise of online payment: the payment provider is not activated for the pilot,
    // and an invitation that opens onto a missing feature is a broken promise on the first visit.
    en: (p) => {
      const org = text(p.organizationName, ORG_FALLBACK.en);
      return compose({
        subject: `${org} set up your resident portal`,
        heading: "Your resident portal is ready",
        paragraphs: [
          `${org} uses Crecy Living to keep you up to date on your home. In your portal you can see your charges and balance, submit maintenance requests, and read the documents and messages your property manager sends you.`,
          "Opening the link below signs you in and sets up your access.",
        ],
        details: invitationDetails(p, "en", { organization: org }),
        ctaLabel: "Open my resident portal",
        ctaUrl: invitationCta(p, "/invitations/accept", "resident"),
        securityNote: `${EMAIL_CHROME.en.invitationLinkExpiry} ${EMAIL_CHROME.en.ignoreIfUnexpected}`,
      }, "en");
    },
    es: (p) => {
      const org = text(p.organizationName, ORG_FALLBACK.es);
      return compose({
        subject: `${org} preparó tu portal de residente`,
        heading: "Tu portal de residente está listo",
        paragraphs: [
          `${org} usa Crecy Living para mantenerte al día sobre tu hogar. En tu portal puedes ver tus cargos y tu saldo, enviar solicitudes de mantenimiento y leer los documentos y mensajes que te envía tu administrador.`,
          "Al abrir el enlace de abajo inicias sesión y activas tu acceso.",
        ],
        details: invitationDetails(p, "es", { organization: org }),
        ctaLabel: "Abrir mi portal de residente",
        ctaUrl: invitationCta(p, "/invitations/accept", "resident", "es-MX"),
        securityNote: `${EMAIL_CHROME.es.invitationLinkExpiry} ${EMAIL_CHROME.es.ignoreIfUnexpected}`,
      }, "es");
    },
    fr: (p) => {
      const org = text(p.organizationName, ORG_FALLBACK.fr);
      return compose({
        subject: `${org} a préparé votre portail résident`,
        heading: "Votre portail résident est prêt",
        paragraphs: [
          `${org} utilise Crecy Living pour vous tenir informé au sujet de votre logement. Dans votre portail, vous pouvez consulter vos frais et votre solde, soumettre des demandes d'entretien et lire les documents et messages de votre gestionnaire.`,
          "En ouvrant le lien ci-dessous, vous vous connectez et activez votre accès.",
        ],
        details: invitationDetails(p, "fr", { organization: org }),
        ctaLabel: "Ouvrir mon portail résident",
        ctaUrl: invitationCta(p, "/invitations/accept", "resident"),
        securityNote: `${EMAIL_CHROME.fr.invitationLinkExpiry} ${EMAIL_CHROME.fr.ignoreIfUnexpected}`,
      }, "fr");
    },
  },

  owner_invitation: {
    en: (p) => {
      const org = text(p.organizationName, ORG_FALLBACK.en);
      return compose({
        subject: `${org} set up your owner portal`,
        heading: "Your owner portal is ready",
        paragraphs: [
          `${org} uses Crecy Owner to share how your properties are doing. In your portal you can review owner statements, respond to approval requests, and read the documents sent to you.`,
          "Opening the link below signs you in and sets up your access.",
        ],
        details: invitationDetails(p, "en", { organization: org }),
        ctaLabel: "Open my owner portal",
        ctaUrl: invitationCta(p, "/invitations/accept", "owner"),
        securityNote: `${EMAIL_CHROME.en.invitationLinkExpiry} ${EMAIL_CHROME.en.ignoreIfUnexpected}`,
      }, "en");
    },
    es: (p) => {
      const org = text(p.organizationName, ORG_FALLBACK.es);
      return compose({
        subject: `${org} preparó tu portal de propietario`,
        heading: "Tu portal de propietario está listo",
        paragraphs: [
          `${org} usa Crecy Owner para compartir cómo van tus propiedades. En tu portal puedes revisar estados de cuenta, responder solicitudes de aprobación y leer los documentos que te envían.`,
          "Al abrir el enlace de abajo inicias sesión y activas tu acceso.",
        ],
        details: invitationDetails(p, "es", { organization: org }),
        ctaLabel: "Abrir mi portal de propietario",
        ctaUrl: invitationCta(p, "/invitations/accept", "owner", "es-MX"),
        securityNote: `${EMAIL_CHROME.es.invitationLinkExpiry} ${EMAIL_CHROME.es.ignoreIfUnexpected}`,
      }, "es");
    },
    fr: (p) => {
      const org = text(p.organizationName, ORG_FALLBACK.fr);
      return compose({
        subject: `${org} a préparé votre portail propriétaire`,
        heading: "Votre portail propriétaire est prêt",
        paragraphs: [
          `${org} utilise Crecy Owner pour partager la performance de vos biens. Dans votre portail, vous pouvez consulter les relevés, répondre aux demandes d'approbation et lire les documents qui vous sont envoyés.`,
          "En ouvrant le lien ci-dessous, vous vous connectez et activez votre accès.",
        ],
        details: invitationDetails(p, "fr", { organization: org }),
        ctaLabel: "Ouvrir mon portail propriétaire",
        ctaUrl: invitationCta(p, "/invitations/accept", "owner"),
        securityNote: `${EMAIL_CHROME.fr.invitationLinkExpiry} ${EMAIL_CHROME.fr.ignoreIfUnexpected}`,
      }, "fr");
    },
  },

  // A secure_link delivery points at a one-time tokenized URL the recipient can open without an
  // account; every other channel points at the portal. `secureLinkUrl` is injected by the worker at
  // send time and never persisted with the job. Nothing here claims the file was inspected or scanned.
  document_delivered: {
    en: (p, audience) => {
      const secure = typeof p.secureLinkUrl === "string" && /^https?:\/\//i.test(p.secureLinkUrl) ? p.secureLinkUrl : null;
      const portal = documentPortalUrl(audience);
      const expires = dateOnly(p.expiresAt);
      return compose({
        subject: `A document is available: ${text(p.documentTitle, "your document")}`,
        heading: text(p.documentTitle, "A document is available"),
        paragraphs: [
          `${text(p.organizationName, ORG_FALLBACK.en)} shared a document with you.`,
          // The second line depends on whether this recipient HAS somewhere to read it. A vendor
          // contact has no Crecy surface (FD-037), so telling them to confirm they have read it in a
          // portal describes a product they cannot open. Say what is actually true instead.
          secure || portal
            ? "Some documents ask you to confirm you have read them."
            : "Your property manager can send you a copy or a secure link on request.",
        ],
        ...(expires && secure ? { details: [{ label: EMAIL_CHROME.en.expiresLabel, value: expires }] } : {}),
        // No portal and no secure link means no button. A recipient with nowhere to go is told what
        // happened and nothing more; the alternative is a link that 404s or asks them to sign in to a
        // product they have no account on.
        ...(secure || portal ? { ctaLabel: secure ? "Open the document" : "Open it in your portal" } : {}),
        ...(secure || portal ? { ctaUrl: secure ?? portal! } : {}),
      }, "en");
    },
    es: (p, audience) => {
      const secure = typeof p.secureLinkUrl === "string" && /^https?:\/\//i.test(p.secureLinkUrl) ? p.secureLinkUrl : null;
      const portal = documentPortalUrl(audience);
      const expires = dateOnly(p.expiresAt);
      return compose({
        subject: `Hay un documento disponible: ${text(p.documentTitle, "tu documento")}`,
        heading: text(p.documentTitle, "Hay un documento disponible"),
        paragraphs: [
          `${text(p.organizationName, ORG_FALLBACK.es)} compartió un documento contigo.`,
          // The second line depends on whether this recipient HAS somewhere to read it. A vendor
          // contact has no Crecy surface (FD-037), so telling them to confirm they have read it in a
          // portal describes a product they cannot open. Say what is actually true instead.
          secure || portal
            ? "Algunos documentos te piden confirmar que los leíste."
            : "Tu administrador puede enviarte una copia o un enlace seguro si lo solicitas.",
        ],
        ...(expires && secure ? { details: [{ label: EMAIL_CHROME.es.expiresLabel, value: expires }] } : {}),
        // No portal and no secure link means no button. A recipient with nowhere to go is told what
        // happened and nothing more; the alternative is a link that 404s or asks them to sign in to a
        // product they have no account on.
        ...(secure || portal ? { ctaLabel: secure ? "Abrir el documento" : "Abrirlo en tu portal" } : {}),
        ...(secure || portal ? { ctaUrl: secure ?? portal! } : {}),
      }, "es");
    },
    fr: (p, audience) => {
      const secure = typeof p.secureLinkUrl === "string" && /^https?:\/\//i.test(p.secureLinkUrl) ? p.secureLinkUrl : null;
      const portal = documentPortalUrl(audience);
      const expires = dateOnly(p.expiresAt);
      return compose({
        subject: `Un document est disponible : ${text(p.documentTitle, "votre document")}`,
        heading: text(p.documentTitle, "Un document est disponible"),
        paragraphs: [
          `${text(p.organizationName, ORG_FALLBACK.fr)} a partagé un document avec vous.`,
          // The second line depends on whether this recipient HAS somewhere to read it. A vendor
          // contact has no Crecy surface (FD-037), so telling them to confirm they have read it in a
          // portal describes a product they cannot open. Say what is actually true instead.
          secure || portal
            ? "Certains documents demandent une confirmation de lecture."
            : "Votre gestionnaire peut vous envoyer une copie ou un lien sécurisé sur demande.",
        ],
        ...(expires && secure ? { details: [{ label: EMAIL_CHROME.fr.expiresLabel, value: expires }] } : {}),
        // No portal and no secure link means no button. A recipient with nowhere to go is told what
        // happened and nothing more; the alternative is a link that 404s or asks them to sign in to a
        // product they have no account on.
        ...(secure || portal ? { ctaLabel: secure ? "Ouvrir le document" : "Ouvrir dans votre portail" } : {}),
        ...(secure || portal ? { ctaUrl: secure ?? portal! } : {}),
      }, "fr");
    },
  },

  // Concise on purpose: the announcement itself is in the portal, and restating it here would send the
  // same words twice and make the message longer than what it is telling you.
  announcement_published: {
    en: (p) => compose({
      subject: text(p.title, "A new announcement from your property manager"),
      heading: text(p.title, "A new announcement"),
      paragraphs: [`${text(p.organizationName, ORG_FALLBACK.en)} posted an announcement for you.`],
      ctaLabel: "Read the announcement",
      ctaUrl: link("/home", "resident"),
    }, "en"),
    es: (p) => compose({
      subject: text(p.title, "Un nuevo aviso de tu administrador"),
      heading: text(p.title, "Un nuevo aviso"),
      paragraphs: [`${text(p.organizationName, ORG_FALLBACK.es)} publicó un aviso para ti.`],
      ctaLabel: "Leer el aviso",
      ctaUrl: link("/home", "resident"),
    }, "es"),
    fr: (p) => compose({
      subject: text(p.title, "Une nouvelle annonce de votre gestionnaire"),
      heading: text(p.title, "Une nouvelle annonce"),
      paragraphs: [`${text(p.organizationName, ORG_FALLBACK.fr)} a publié une annonce pour vous.`],
      ctaLabel: "Lire l'annonce",
      ctaUrl: link("/home", "resident"),
    }, "fr"),
  },

  // The message text itself is deliberately NOT in the email: it is not suppressible category mail
  // going to an address we cannot assume is private, and the portal is one click away.
  conversation_message_received: {
    en: () => compose({
      subject: "You have a new message",
      heading: "You have a new message",
      paragraphs: ["There is a new message waiting in your Crecy conversation."],
      ctaLabel: "Read the message",
      ctaUrl: link("/messages", "resident"),
    }, "en"),
    es: () => compose({
      subject: "Tienes un mensaje nuevo",
      heading: "Tienes un mensaje nuevo",
      paragraphs: ["Hay un mensaje nuevo esperando en tu conversación de Crecy."],
      ctaLabel: "Leer el mensaje",
      ctaUrl: link("/messages", "resident"),
    }, "es"),
    fr: () => compose({
      subject: "Vous avez un nouveau message",
      heading: "Vous avez un nouveau message",
      paragraphs: ["Un nouveau message vous attend dans votre conversation Crecy."],
      ctaLabel: "Lire le message",
      ctaUrl: link("/messages", "resident"),
    }, "fr"),
  },
};

const RENTAL_ACTIONS = {
  en: { dashboard: "Open Crecy dashboard", application: "Track my application", sign: "Review and sign lease",
    agreement: "Open my lease", conversation: "Read the reply", listing: "View the rental", reference: "Reference",
    tourChange: "Ask to change the tour",
    time: "Tour time", place: "Meeting location", expires: "Sign by",
    expiry: "If your invitation expires, ask your landlord for a new one. If you weren’t expecting this invitation, ignore this email." },
  es: { dashboard: "Abrir el panel de Crecy", application: "Ver mi solicitud", sign: "Revisar y firmar el contrato",
    agreement: "Abrir mi contrato", conversation: "Leer la respuesta", listing: "Ver el alquiler", reference: "Referencia",
    tourChange: "Solicitar un cambio de visita",
    time: "Hora de la visita", place: "Lugar de encuentro", expires: "Fecha límite para firmar",
    expiry: "Si la invitación vence, pide otra al propietario. Si no esperabas esta invitación, ignora este mensaje." },
  fr: { dashboard: "Ouvrir le tableau de bord Crecy", application: "Suivre ma demande", sign: "Examiner et signer le bail",
    agreement: "Ouvrir mon bail", conversation: "Lire la réponse", listing: "Voir le logement", reference: "Référence",
    tourChange: "Demander un changement de visite",
    time: "Heure de la visite", place: "Lieu de rendez-vous", expires: "Date limite de signature",
    expiry: "Si l’invitation expire, demandez-en une nouvelle au propriétaire. Si vous ne vous attendiez pas à cette invitation, ignorez ce courriel." },
};

function renderRentalLifecycle(
  code: RentalLifecycleTemplate,
  p: Record<string, unknown>,
  language: NotificationLanguage,
): RenderedNotification | null {
  const copy = rentalLifecycleCopy[code];
  const [subject, detail] = copy[language];
  const labels = RENTAL_ACTIONS[language];
  const uuid = (value: unknown) => {
    const parsed = z.uuid().safeParse(value);
    return parsed.success ? parsed.data : null;
  };
  const agreementId = uuid(p.agreementId);
  const unitId = uuid(p.unitId);
  const listingId = uuid(p.publicId);
  const reference = [p.applicationReference, p.inquiryReference, p.tourReference].find(
    (value): value is string => typeof value === "string" && /^(APP|INQ|TOUR|TRQ)-[0-9A-F]{12}$/.test(value),
  );
  const appReference = reference?.startsWith("APP-") ? reference : null;
  const rentals = rentalsOrigin();
  const details = reference ? [{ label: labels.reference, value: reference }] : [];
  let target: { label: string; url: string } | null = null;
  switch (copy.destination) {
    case "tourOperator":
    case "applicationOperator":
      if (unitId) {
        const section = copy.destination === "tourOperator" ? "tours" : "applications";
        const exactReference = section === "tours" ? reference?.startsWith("TOUR-") : reference?.startsWith("APP-");
        const query = exactReference ? `?ref=${reference}` : "";
        target = { label: labels.dashboard, url: link(`/app/rentals/${unitId}/${section}${query}`, "operator") };
      }
      break;
    case "applicationRenter":
      if (appReference && rentals && code !== "rental_application_closed" && code !== "rental_application_withdrawn") {
        target = { label: labels.application, url: `${rentals}/applications?ref=${appReference}` };
      }
      break;
    case "agreementInvite": {
      if (!agreementId || typeof p.signingInvitationToken !== "string" || !/^[a-f0-9]{64}$/.test(p.signingInvitationToken)) return null;
      target = { label: labels.sign, url: link(`/documents/agreements/claim#token=${p.signingInvitationToken}`, "resident") };
      const deadline = formatZonedDateTime(p.expiresAt, "UTC", language);
      if (deadline) details.push({ label: labels.expires, value: deadline });
      break;
    }
    case "agreementOperator":
      if (agreementId) target = { label: labels.dashboard, url: link(`/app/agreements/${agreementId}`, "operator") };
      break;
    case "agreementRenter":
      if (agreementId) target = { label: labels.agreement, url: link(`/documents/agreements/${agreementId}`, "resident") };
      break;
    case "tourRenter":
      if (rentals && listingId) target = { label: labels.listing, url: `${rentals}/l/${listingId}#rental-actions` };
      if (code === "rental_tour_rescheduled") {
        const conversation = tourConversationLink(p.tourReference);
        if (conversation) target = { label: labels.tourChange, url: conversation };
        const time = formatZonedDateTime(p.confirmedStartAt, p.timeZone, language);
        const place = text(p.meetingLocation);
        if (time) details.push({ label: labels.time, value: time });
        if (place) details.push({ label: labels.place, value: place });
      }
      break;
    case "inquiryOperator": {
      const url = inquiryWorkspaceLink(p);
      if (url) target = { label: labels.dashboard, url };
      break;
    }
    case "conversationRenter":
      if (!rentals || typeof p.conversationToken !== "string" || !/^[a-f0-9]{64}$/.test(p.conversationToken)) return null;
      target = { label: labels.conversation, url: `${rentals}/inquiries/conversation#token=${p.conversationToken}` };
      break;
  }
  return compose({
    subject, heading: subject, paragraphs: [detail], details,
    ...(target ? { ctaLabel: target.label, ctaUrl: target.url } : {}),
    ...(copy.destination === "agreementInvite" ? { securityNote: labels.expiry } : {}),
  }, language);
}

/** Every template code that exists, so other modules can assert they cover all of them. */
export const TEMPLATE_CODES = [...Object.keys(TEMPLATES), ...Object.keys(rentalLifecycleCopy)];

/** True when the worker knows how to render this template — an unknown code is a non-retryable failure. */
export function hasTemplate(templateCode: string): boolean {
  return Object.hasOwn(TEMPLATES, templateCode) || isRentalLifecycleTemplate(templateCode);
}

export function renderNotification(job: NotificationJobForRender): RenderedNotification | null {
  const language = resolveLanguage(job.locale);
  if (isRentalLifecycleTemplate(job.templateCode)) {
    return renderRentalLifecycle(job.templateCode, job.payload ?? {}, language);
  }
  if (!Object.hasOwn(TEMPLATES, job.templateCode)) return null;
  const byLanguage = TEMPLATES[job.templateCode];
  const build = byLanguage[language] ?? byLanguage.en;
  return build(job.payload ?? {}, job.audience ?? null);
}
