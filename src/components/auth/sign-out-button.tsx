import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";
import { signOutAction } from "@/lib/auth/sign-out";

export function SignOutButton({ compact = false, locale = "en-US" }: { compact?: boolean; locale?: AuthEntryLocale }) {
  const label = locale === "es-MX" ? "Cerrar sesión" : "Sign out";
  return (
    <form action={signOutAction} className="shrink-0">
      <Button type="submit" size={compact ? "icon" : "sm"} variant={compact ? "ghost" : "outline"} aria-label={label} title={label}>
        <LogOut aria-hidden className="h-[1.05rem] w-[1.05rem]" />
        {compact ? null : label}
      </Button>
    </form>
  );
}
