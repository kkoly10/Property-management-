import Link from "next/link";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import type { RentalTenancy } from "@/lib/data/homeowner-rentals";
import { getNotificationPreferencesWorkspace } from "@/lib/data/notification-preferences";
import { getPaymentConnectionWorkspace } from "@/lib/data/payment-connections";
import { operatorNotificationPreferencesHref } from "@/lib/notifications/preference-routes";
import { createClient } from "@/lib/supabase/server";
import { inspectionWorkspace } from "@/lib/tenancies/condition-inspection";
import { rentalDetailsPath, rentalLeaseHistoryPath } from "../existing-renter-path";

type InspectionProgress =
  | { status: "blocked" | "choose" | "unavailable" }
  | { status: "recorded" | "draft" | "review" | "noRecord"; href: string };

async function readInspectionProgress(organizationId: string, tenancies: RentalTenancy[]): Promise<InspectionProgress> {
  const current = tenancies.filter(({ status }) => status !== "scheduled");
  const relevant = current.length ? current : tenancies;
  if (relevant.length === 0) return { status: "blocked" };
  if (relevant.length > 1) return { status: "choose" };
  const tenancyId = relevant[0].id;
  if (!tenancyId) return { status: "unavailable" };

  try {
    const client = await createClient();
    const { data, error } = await client.rpc("list_tenancy_condition_inspections", {
      p_organization_id: organizationId, p_tenancy_id: tenancyId, p_before_at: null, p_before_id: null,
    });
    const parsed = inspectionWorkspace.safeParse(data);
    if (error || !parsed.success) return { status: "unavailable" };
    const href = `/app/tenancies/${tenancyId}/inspections`;
    const moveIn = parsed.data.items.filter(({ purpose }) => purpose === "move_in");
    const finalized = moveIn.find(({ finalizedAt }) => finalizedAt !== null);
    if (finalized) return { status: "recorded", href: `${href}?inspection=${finalized.id}` };
    if (parsed.data.nextCursor) return { status: "review", href };
    return { status: moveIn.length ? "draft" : "noRecord", href };
  } catch {
    return { status: "unavailable" };
  }
}

export async function readOptionalRentalSetup(organizationId: string, operatingEntityId: string | undefined, tenancies: RentalTenancy[]) {
  const [payment, notifications, inspection] = await Promise.all([
    operatingEntityId ? getPaymentConnectionWorkspace(organizationId) : null,
    getNotificationPreferencesWorkspace(),
    readInspectionProgress(organizationId, tenancies),
  ]);
  const connection = payment?.mode === "ready" ? payment.items.find((item) =>
    item.organizationId === organizationId && item.operatingEntityId === operatingEntityId) : undefined;
  return {
    payment: !connection ? "unavailable" : connection.status === "not_connected" ? "notConnected"
      : connection.status === "enabled" && connection.providerConnectionId ? "recorded" : "review",
    notifications: notifications.mode !== "ready" || !notifications.profile ? "unavailable"
      : notifications.profile.version > 1 ? "saved" : "defaults",
    inspection,
  } as const;
}

const copy = {
  "en-US": {
    heading: "Optional rental setup",
    payment: "Online rent payments",
    paymentStates: { notConnected: "No payment connection on record for this rental’s operating entity.",
      recorded: "Payment connection on record. Review collection eligibility in payment settings.",
      review: "The recorded payment connection needs review.", unavailable: "Payment connection status is unavailable." },
    paymentLink: "Open payment settings",
    notifications: "Your notifications",
    notificationStates: { defaults: "Your account is using the default notification preferences.",
      saved: "Your personal notification preferences are saved.", unavailable: "Your notification preferences are unavailable." },
    notificationLink: "Review your preferences",
    inspection: "Move-in inspection",
    inspectionStates: { blocked: "Record a tenancy for this rental before opening its move-in inspection.",
      choose: "Choose the tenancy you want to inspect.", unavailable: "Move-in inspection status is unavailable.",
      recorded: "A finalized move-in inspection is on record.", draft: "A move-in inspection is saved as a draft.",
      review: "Check the inspection register for an earlier move-in inspection.", noRecord: "No move-in inspection is on record for this tenancy." },
    chooseTenancy: "Open rental history", inspectionLink: "Review inspection records",
  },
  "es-MX": {
    heading: "Configuración opcional de la renta",
    payment: "Pagos de renta en línea",
    paymentStates: { notConnected: "No hay una conexión de pagos registrada para la entidad operativa de esta renta.",
      recorded: "Hay una conexión de pagos registrada. Revisa en la configuración si puedes cobrar en línea.",
      review: "La conexión de pagos registrada requiere revisión.", unavailable: "El estado de la conexión de pagos no está disponible." },
    paymentLink: "Abre la configuración de pagos",
    notifications: "Tus notificaciones",
    notificationStates: { defaults: "Tu cuenta usa las preferencias de notificación predeterminadas.",
      saved: "Se guardaron tus preferencias personales de notificación.", unavailable: "Tus preferencias de notificación no están disponibles." },
    notificationLink: "Revisa tus preferencias",
    inspection: "Inspección de entrada",
    inspectionStates: { blocked: "Registra un contrato para esta renta antes de abrir su inspección de entrada.",
      choose: "Elige el contrato para el que quieres hacer una inspección.", unavailable: "El estado de la inspección de entrada no está disponible.",
      recorded: "Hay una inspección de entrada finalizada en el registro.", draft: "Hay un borrador de inspección de entrada.",
      review: "Consulta el registro para ver si hay una inspección de entrada anterior.", noRecord: "No hay una inspección de entrada registrada para este contrato." },
    chooseTenancy: "Abre el historial de la renta", inspectionLink: "Revisa el registro de inspecciones",
  },
};

export function OptionalRentalSetup({ setup, unitId, locale }: {
  setup: Awaited<ReturnType<typeof readOptionalRentalSetup>>; unitId: string; locale: AuthEntryLocale;
}) {
  const text = copy[locale];
  const preferencesHref = operatorNotificationPreferencesHref(locale, rentalDetailsPath(unitId, locale));
  const linkClass = "mt-1 inline-block font-medium text-primary underline";
  return <section lang={locale} aria-labelledby="optional-rental-setup" className="rounded-xl border bg-card p-4 sm:p-6">
    <h2 id="optional-rental-setup" className="text-xl font-semibold">{text.heading}</h2>
    <ul className="mt-3 divide-y">
      <li className="py-3"><h3 className="font-medium">{text.payment}</h3>
        <p className="text-sm text-muted-foreground">{text.paymentStates[setup.payment]}</p>
        {setup.payment !== "unavailable" && <Link href="/settings/payments" className={linkClass}>{text.paymentLink}</Link>}
      </li>
      <li className="py-3"><h3 className="font-medium">{text.notifications}</h3>
        <p className="text-sm text-muted-foreground">{text.notificationStates[setup.notifications]}</p>
        {setup.notifications !== "unavailable" && <Link href={preferencesHref} className={linkClass}>{text.notificationLink}</Link>}
      </li>
      <li className="py-3"><h3 className="font-medium">{text.inspection}</h3>
        <p className="text-sm text-muted-foreground">{text.inspectionStates[setup.inspection.status]}</p>
        {"href" in setup.inspection && <Link href={setup.inspection.href} className={linkClass}>{text.inspectionLink}</Link>}
        {setup.inspection.status === "choose" && <Link href={rentalLeaseHistoryPath(unitId, locale)} className={linkClass}>{text.chooseTenancy}</Link>}
      </li>
    </ul>
  </section>;
}
