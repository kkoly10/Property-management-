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

export type NavigationItem = { label: string; href: string; icon: LucideIcon };
export type NavigationGroup = { label: string; items: NavigationItem[] };

export const overview: NavigationItem = { label: "Overview", href: "/app", icon: CircleGauge };

export const groups: NavigationGroup[] = [
  {
    label: "Portfolio",
    items: [
      { label: "Properties", href: "/app/properties", icon: Building2 },
      { label: "Residents", href: "/app/residents", icon: Users },
      { label: "Leases", href: "/app/leases", icon: FileSignature },
      { label: "Lease signing", href: "/app/agreements", icon: PenLine },
      { label: "Imports", href: "/app/imports", icon: Upload },
    ],
  },
  {
    label: "Operations",
    items: [
      { label: "Maintenance", href: "/app/maintenance", icon: Wrench },
      { label: "Owner approvals", href: "/app/owner-approvals", icon: FileCheck2 },
      { label: "Vendors", href: "/app/vendors", icon: HardHat },
      { label: "Messages", href: "/app/messages", icon: MessageSquareText },
      { label: "Follow-ups", href: "/app/follow-ups", icon: Bell },
      { label: "Announcements", href: "/app/announcements", icon: Megaphone },
    ],
  },
  {
    label: "Money",
    items: [
      { label: "Payments", href: "/app/payments", icon: CreditCard },
      { label: "Owners", href: "/app/owners", icon: Landmark },
      { label: "Owner statements", href: "/app/owner-statements", icon: FileText },
      { label: "Rent roll", href: "/app/rent-roll", icon: TableProperties },
    ],
  },
  {
    label: "Records",
    items: [
      { label: "Documents", href: "/app/documents", icon: FileText },
    ],
  },
];

export type WorkspaceExperience = "self_managing" | "property_manager";
/**
 * Self-managing landlords get a shorter list. Owner approvals and follow-ups are property-manager
 * tools (an owner approving a manager's work order; a manager chasing a rental lead), so a landlord
 * who is their own owner never needs them in the menu. The routes still exist and are protected by
 * their own permissions; this only decides what the menu offers.
 */
export function navigationFor(experience: WorkspaceExperience) {
  if (experience !== "self_managing") return { overview, groups };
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
    ] }],
  };
}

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

export function PrimaryNavigation({ experience = "property_manager" }: { experience?: WorkspaceExperience }) {
  const navigation = navigationFor(experience);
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
