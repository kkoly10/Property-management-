"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { ArrowRight, ShieldCheck } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { groups, roleOffers } from "@/components/app/primary-navigation";
import { roleLabels } from "@/lib/staff/role-summaries";

type Outside = { page: string; home: { href: string; label: string } };

const technicianPaths = ["/app/maintenance", "/app/search"];

/**
 * A page the menu does not offer this role, reached by typing or pasting its address. The pages and
 * commands already refuse the data and the changes; what reached the screen was an empty list or a
 * form that could only fail, which reads as "something is broken" rather than "not your job".
 *
 * The rule is the menu's own (`roleOffers`), so the menu and the pages cannot disagree. A technician
 * is held to their jobs (and search), matching the one-entry menu they are given. Pages that are not
 * in the menu (a tenancy, a rental) are left to answer for themselves.
 */
export function pageOutsideRole(pathname: string, roleCode?: string): Outside | null {
  if (!roleCode || pathname === "/app") return null;
  const within = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  const item = groups.flatMap((group) => group.items)
    .filter((candidate) => within(candidate.href))
    .sort((a, b) => b.href.length - a.href.length)[0];
  if (roleCode === "maintenance_technician") {
    if (technicianPaths.some(within)) return null;
    return { page: item?.label ?? "This page", home: { href: "/app/maintenance", label: "Go to My work" } };
  }
  if (!item || roleOffers(roleCode, item)) return null;
  return { page: item.label, home: { href: "/app", label: "Go to Overview" } };
}

export function RoleAreaGate({ roleCode, children }: { roleCode?: string; children: React.ReactNode }) {
  const outside = pageOutsideRole(usePathname() ?? "", roleCode);
  if (!outside) return <>{children}</>;
  const role = roleLabels[roleCode ?? ""] ?? "member of staff";
  return <div className="mx-auto max-w-xl space-y-4 py-10">
    <Alert variant="info">
      <ShieldCheck className="h-5 w-5" />
      <AlertTitle>{outside.page} isn&apos;t part of your role</AlertTitle>
      <AlertDescription>
        Your role in this workspace is {role}, so there is nothing on this page for you to see or change. If you need it,
        ask a workspace admin to change your role.
      </AlertDescription>
    </Alert>
    <Button asChild variant="outline"><Link href={outside.home.href}>{outside.home.label}<ArrowRight aria-hidden="true" className="h-4 w-4" /></Link></Button>
  </div>;
}
