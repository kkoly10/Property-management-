"use client";

import Link from "next/link";
import {
  Bell,
  Building2,
  CircleGauge,
  CreditCard,
  FileCheck2,
  FileSignature,
  FileText,
  HardHat,
  Landmark,
  Megaphone,
  MessageSquareText,
  PenLine,
  TableProperties,
  Upload,
  Users,
  Wrench,
} from "lucide-react";
import { usePathname } from "next/navigation";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * `needs` names what a role must hold for the page to be of any use to it: a domain ("finance", any
 * finance permission) or an exact permission ("property.manage"). An item without `needs` is offered
 * to every member of staff. This only decides what the menu offers; each page and command still
 * checks the role itself.
 */
export type NavigationItem = { label: string; href: string; icon: LucideIcon; needs?: readonly string[] };
export type NavigationGroup = { label: string; items: NavigationItem[] };

export const overview: NavigationItem = { label: "Overview", href: "/app", icon: CircleGauge };

export const groups: NavigationGroup[] = [
  {
    label: "Portfolio",
    items: [
      { label: "Properties", href: "/app/properties", icon: Building2, needs: ["property"] },
      { label: "Residents", href: "/app/residents", icon: Users, needs: ["resident"] },
      { label: "Leases", href: "/app/leases", icon: FileSignature, needs: ["lease"] },
      { label: "Lease signing", href: "/app/agreements", icon: PenLine, needs: ["lease"] },
      { label: "Imports", href: "/app/imports", icon: Upload, needs: ["property.manage"] },
    ],
  },
  {
    label: "Operations",
    items: [
      { label: "Maintenance", href: "/app/maintenance", icon: Wrench, needs: ["maintenance"] },
      { label: "Owner approvals", href: "/app/owner-approvals", icon: FileCheck2, needs: ["maintenance.manage", "owner.manage"] },
      { label: "Vendors", href: "/app/vendors", icon: HardHat, needs: ["maintenance.manage"] },
      { label: "Messages", href: "/app/messages", icon: MessageSquareText },
      { label: "Follow-ups", href: "/app/follow-ups", icon: Bell },
      { label: "Announcements", href: "/app/announcements", icon: Megaphone },
    ],
  },
  {
    label: "Money",
    items: [
      { label: "Payments", href: "/app/payments", icon: CreditCard, needs: ["finance"] },
      { label: "Owners", href: "/app/owners", icon: Landmark, needs: ["owner"] },
      { label: "Owner statements", href: "/app/owner-statements", icon: FileText, needs: ["owner", "finance"] },
      { label: "Rent roll", href: "/app/rent-roll", icon: TableProperties, needs: ["finance"] },
    ],
  },
  {
    label: "Records",
    items: [
      { label: "Documents", href: "/app/documents", icon: FileText, needs: ["documents"] },
    ],
  },
];

/**
 * What each staff role holds, mirroring `public.role_permissions`. The database is the authority; this
 * copy exists so the menu does not offer a coordinator the money pages or a leasing agent the repair
 * queue. A role this list has not heard of is offered everything, and the pages answer for themselves.
 */
export const rolePermissions: Record<string, readonly string[]> = {
  org_owner: ["*"],
  org_admin: ["organization.manage", "property.manage", "lease.manage", "resident.manage", "finance.manage", "maintenance.manage", "owner.manage", "documents.manage"],
  property_manager: ["property.manage", "lease.manage", "resident.manage", "maintenance.manage", "documents.manage", "finance.read", "owner.read"],
  leasing_agent: ["lease.manage", "resident.manage", "documents.manage", "property.read"],
  accountant: ["finance.manage", "owner.manage", "lease.read", "property.read", "resident.read", "documents.read"],
  maintenance_coordinator: ["maintenance.manage", "property.read", "resident.read", "documents.read"],
  maintenance_technician: ["maintenance.read", "maintenance.work"],
  read_only_auditor: ["property.read", "resident.read", "lease.read", "finance.read", "maintenance.read", "owner.read", "documents.read"],
};

export function roleOffers(roleCode: string | undefined, item: NavigationItem) {
  const held = roleCode ? rolePermissions[roleCode] : undefined;
  if (!held || held.includes("*") || !item.needs) return true;
  return item.needs.some((need) => held.some((permission) => permission === need || permission.startsWith(`${need}.`)));
}

export type WorkspaceExperience = "self_managing" | "property_manager";
/**
 * Self-managing landlords get a shorter list. Owner approvals and follow-ups are property-manager
 * tools (an owner approving a manager's work order; a manager chasing a rental lead), so a landlord
 * who is their own owner never needs them in the menu. The routes still exist and are protected by
 * their own permissions; this only decides what the menu offers.
 *
 * A landlord with more than one rental (`portfolio`) is running a small business, not renting a room, so
 * the rent roll, lease signing, vendors and announcements join the menu. They stay on this path rather
 * than a third one: the tools are the same pages a property manager uses.
 */
export function navigationFor(experience: WorkspaceExperience, roleCode?: string, { portfolio = false }: { portfolio?: boolean } = {}) {
  // A technician has one place to be: their own jobs. The maintenance page opens on them.
  if (roleCode === "maintenance_technician") {
    return { overview: { label: "My work", href: "/app/maintenance", icon: Wrench }, groups: [] };
  }
  if (experience !== "self_managing") {
    return {
      overview,
      groups: groups
        .map((group) => ({ ...group, items: group.items.filter((item) => roleOffers(roleCode, item)) }))
        .filter((group) => group.items.length > 0),
    };
  }
  return {
    overview: { ...overview, label: "Home" },
    groups: [{ label: "Your rental", items: [
      { label: "My rentals", href: "/app/rentals", icon: Building2 },
      { label: "Renters", href: "/app/residents", icon: Users },
      { label: "Agreements", href: "/app/leases", icon: FileSignature },
      { label: "Payments", href: "/app/payments", icon: CreditCard },
      { label: "Maintenance", href: "/app/maintenance", icon: Wrench },
      { label: "Messages", href: "/app/messages", icon: MessageSquareText },
      { label: "Documents", href: "/app/documents", icon: FileText },
    ] }, ...(portfolio ? [{ label: "Your portfolio", items: PORTFOLIO_TOOLS
      .map((href) => groups.flatMap((group) => group.items).find((item) => item.href === href)!)
      .filter((item) => roleOffers(roleCode, item)) }] : [])],
  };
}

const PORTFOLIO_TOOLS = ["/app/rent-roll", "/app/agreements", "/app/vendors", "/app/announcements"];

export function isActive(pathname: string, href: string) {
  return href === "/app" ? pathname === href : pathname.startsWith(href);
}

function NavigationLink({
  label,
  href,
  icon: Icon,
}: {
  label: string;
  href: string;
  icon: LucideIcon;
}) {
  const pathname = usePathname();
  const active = isActive(pathname, href);

  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex items-center gap-3 rounded-r-lg px-3 py-2 text-[0.875rem] font-medium transition-colors",
        "before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-transparent",
        active
          ? "bg-[var(--brand-subtle)] text-foreground before:bg-primary"
          : "text-muted-foreground hover:bg-muted/65 hover:text-foreground",
      )}
    >
      <Icon aria-hidden="true" className={cn("h-[1.05rem] w-[1.05rem]", active && "text-primary")} />
      <span className="truncate">{label}</span>
    </Link>
  );
}

export function PrimaryNavigation({ experience = "property_manager", roleCode, portfolio = false }: { experience?: WorkspaceExperience; roleCode?: string; portfolio?: boolean }) {
  const navigation = navigationFor(experience, roleCode, { portfolio });
  return (
    <nav aria-label="Primary" className="flex-1 overflow-y-auto px-3 pb-4">
      <div className="mb-4">
        <NavigationLink {...navigation.overview} />
      </div>
      <div className="space-y-5">
        {navigation.groups.map((group) => (
          <section key={group.label} aria-label={group.label}>
            <div className="mb-1.5 px-3 text-[0.72rem] font-semibold tracking-[0.015em] text-muted-foreground/75">
              {group.label}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => <NavigationLink key={item.href} {...item} />)}
            </div>
          </section>
        ))}
      </div>
    </nav>
  );
}
