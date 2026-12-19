import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft, Bell, ChevronRight, CircleUserRound, CreditCard, FileLock2, Landmark, Monitor, ShieldCheck, Store, UsersRound, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { authEntryLocale, type AuthEntryLocale } from "@/lib/auth/entry-locale";
import { SESSION_SETTINGS_PATH } from "@/lib/auth/session-settings-path";
import { getOrganizationContext } from "@/lib/organization/context";
import { workspaceHomePath } from "@/lib/organization/onboarding-copy";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Settings" };

const ADMIN_ROLES = new Set(["org_owner", "org_admin"]);

/** `returns`: the page reads `returnTo` for its back link, so it can bring the person back here. */
type Entry = { key: string; href: string; icon: typeof Bell; adminOnly?: boolean; returns?: boolean };

const ENTRIES: Entry[] = [
  { key: "profile", href: "/settings/profile", icon: CircleUserRound, returns: true },
  { key: "payments", href: "/settings/payments", icon: Landmark },
  { key: "billing", href: "/settings/billing", icon: CreditCard, adminOnly: true },
  { key: "team", href: "/settings/team", icon: UsersRound },
  { key: "maintenance", href: "/settings/maintenance", icon: Wrench, adminOnly: true },
  { key: "notifications", href: "/settings/notifications", icon: Bell, returns: true },
  { key: "security", href: "/settings/security/mfa", icon: ShieldCheck, returns: true },
  { key: "sessions", href: SESSION_SETTINGS_PATH, icon: Monitor, returns: true },
  { key: "privacy", href: "/settings/privacy", icon: FileLock2, returns: true },
  { key: "closure", href: "/settings/organization-closure", icon: Store, adminOnly: true },
];

const COPY = {
  "en-US": {
    back: "Back to your workspace",
    heading: "Settings",
    lead: "Manage how your workspace gets paid, who can use it, and how your account is protected.",
    entries: {
      profile: ["Your profile", "Your name and photo, shown to residents on repairs assigned to you."],
      payments: ["Rent payments", "Connect a bank account so residents can pay rent online."],
      billing: ["Subscription", "Your Crecy plan, trial and invoices."],
      team: ["Team access", "Invite people, choose what they can do, and remove access."],
      maintenance: ["Repair approvals", "Choose when an owner must approve a repair before work starts."],
      notifications: ["Notifications", "Choose which emails you get."],
      security: ["Two-step verification", "Add an authenticator app to protect your account."],
      sessions: ["Signed-in devices", "See where you're signed in and sign out other devices."],
      privacy: ["Privacy requests", "Ask for a copy of your data or ask us to delete it."],
      closure: ["Close workspace", "See what needs to be finished before closing this workspace."],
    },
  },
  "es-MX": {
    back: "Volver a tu espacio de trabajo",
    heading: "Configuración",
    lead: "Administra cómo recibe pagos tu espacio de trabajo, quién puede usarlo y cómo se protege tu cuenta.",
    entries: {
      profile: ["Tu perfil", "Tu nombre y tu foto, que los residentes ven en las reparaciones que tienes asignadas."],
      payments: ["Pagos de renta", "Conecta una cuenta bancaria para que los residentes paguen la renta en línea."],
      billing: ["Suscripción", "Tu plan de Crecy, la prueba y las facturas."],
      team: ["Acceso del equipo", "Invita personas, elige lo que pueden hacer y retira el acceso."],
      maintenance: ["Aprobación de reparaciones", "Elige cuándo un propietario debe aprobar una reparación antes de empezar."],
      notifications: ["Notificaciones", "Elige qué correos recibes."],
      security: ["Verificación en dos pasos", "Agrega una app de autenticación para proteger tu cuenta."],
      sessions: ["Dispositivos con sesión iniciada", "Consulta dónde iniciaste sesión y cierra la sesión en otros dispositivos."],
      privacy: ["Solicitudes de privacidad", "Pide una copia de tus datos o pide que los eliminemos."],
      closure: ["Cerrar el espacio de trabajo", "Consulta qué falta terminar antes de cerrar este espacio de trabajo."],
    },
  },
} satisfies Record<AuthEntryLocale, { back: string; heading: string; lead: string; entries: Record<string, [string, string]> }>;

function entryHref({ href, returns }: Entry, locale: AuthEntryLocale) {
  const search = new URLSearchParams();
  if (returns) search.set("returnTo", locale === "es-MX" ? "/settings?lang=es-MX" : "/settings");
  if (locale === "es-MX") search.set("lang", locale);
  return search.size ? `${href}?${search}` : href;
}

/**
 * One place to find every setting. The sidebar's "Settings" link used to open rent payment
 * connections directly, so a landlord looking for two-step verification or the subscription had no
 * page that listed them.
 */
export default async function SettingsPage({ searchParams }: { searchParams: Promise<{ lang?: string | string[] }> }) {
  const [context, query] = await Promise.all([getOrganizationContext(), searchParams]);
  if (context.state === "none") redirect("/onboarding/organization");
  const locale = authEntryLocale(query.lang);
  const copy = COPY[locale];
  // Preview mode has no membership to read and shows everything.
  const admin = context.state === "setup" || Boolean(context.active && ADMIN_ROLES.has(context.active.roleCode));
  const entries = ENTRIES.filter((entry) => admin || !entry.adminOnly);

  return (
    <main lang={locale} className="min-h-screen gutter-5 py-5 lg:gutter-8 lg:py-10">
      <div className="mx-auto max-w-3xl space-y-6">
        <Button variant="ghost" asChild><Link href={workspaceHomePath(locale)}><ArrowLeft aria-hidden="true" className="h-4 w-4" />{copy.back}</Link></Button>
        <div>
          <h1 className="text-3xl font-semibold tracking-[-0.035em]">{copy.heading}</h1>
          {context.active ? <p className="mt-1 text-sm font-medium text-muted-foreground">{context.active.displayName}</p> : null}
          <p className="mt-2 text-muted-foreground">{copy.lead}</p>
        </div>
        <ul className="divide-y overflow-hidden rounded-xl border bg-card">
          {entries.map((entry) => {
            const { key, icon: Icon } = entry;
            const [title, description] = copy.entries[key as keyof typeof copy.entries];
            return (
              <li key={key}>
                <Link href={entryHref(entry, locale)} className="group flex items-center gap-4 px-5 py-4 transition-colors hover:bg-muted/55 focus-visible:bg-muted/55 focus-visible:outline-none">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-secondary text-secondary-foreground"><Icon aria-hidden="true" className="h-5 w-5" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold group-hover:text-primary">{title}</span>
                    <span className="mt-0.5 block text-sm text-muted-foreground">{description}</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </main>
  );
}
