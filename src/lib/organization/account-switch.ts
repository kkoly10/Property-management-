import "server-only";
import { cookies } from "next/headers";
import { ACTIVE_ORGANIZATION_COOKIE } from "@/lib/organization/context";

type SessionReader = { auth: { getUser?: () => Promise<{ data: { user: { id: string } | null } }> } };

/**
 * The account signed in on this browser before a new sign-in, or null when there is none or it
 * cannot be read. Never throws: a sign-in must not fail because the old session was unreadable.
 */
export async function signedInUserBefore(supabase: SessionReader): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getUser!();
    return data.user?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * The remembered workspace belongs to the account that chose it.
 *
 * `getOrganizationContext` reports a remembered workspace the account no longer belongs to as
 * "revoked", and must never swap in another one (file 27 §5.A3). That rule is right for the account
 * that made the choice, but a sign-in can hand the browser to a different account: a landlord opens a
 * sign-in link for their second account, or someone signs in after another person's session expired.
 * The new account was then told "your access was revoked or has expired" about a workspace it never
 * had. So a sign-in keeps the choice only when the same account is signed in before and after;
 * otherwise the new account starts from its own memberships. Best effort: clearing a preference must
 * never block the sign-in itself.
 */
export async function keepWorkspaceChoiceOnlyForSameAccount(before: string | null, after: string | null | undefined) {
  if (before && after && before === after) return;
  try {
    const store = await cookies();
    if (store.get(ACTIVE_ORGANIZATION_COOKIE)) store.delete(ACTIVE_ORGANIZATION_COOKIE);
  } catch {
    // Outside a request scope there is no browser preference to clear.
  }
}
