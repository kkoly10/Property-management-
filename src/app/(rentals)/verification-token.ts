/**
 * One-time email links for rental questions, tours and applications carry their token in the URL
 * fragment (`#token=…`). The verify pages remove the fragment so the credential does not stay in the
 * address bar, browser history or a screenshot. Removing it used to have a cost: a refresh found no
 * token and told the renter a still-valid link was "invalid or expired".
 *
 * The token is now kept in this tab's sessionStorage until the server says the link is no longer
 * valid. sessionStorage belongs to one tab, is never sent with requests, and is cleared when the tab
 * closes. If storage is unavailable the page still works from memory, exactly as before.
 */
const TOKEN = /^[0-9a-f]{64}$/;

export type VerificationToken = { name: string; value: string };

function storageKey(scope: string) {
  return `crecy.verification.${scope}`;
}

/**
 * Read the token for `scope` from the fragment (preferring `names` in order), remember it for this tab
 * and remove the fragment. Without a fragment, return the token remembered for this tab, if any.
 */
export function takeVerificationToken(scope: string, names: readonly string[]): VerificationToken | null {
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  if (window.location.hash) {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  }
  const name = names.find((candidate) => fragment.has(candidate));
  if (name !== undefined) {
    const value = fragment.get(name)?.trim().toLowerCase() ?? "";
    if (!TOKEN.test(value)) {
      forgetVerificationToken(scope);
      return null;
    }
    try {
      window.sessionStorage.setItem(storageKey(scope), JSON.stringify({ name, value }));
    } catch {
      // Storage can be disabled. The token still works until the page is reloaded.
    }
    return { name, value };
  }
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(storageKey(scope)) ?? "null");
    if (stored && typeof stored === "object" && "name" in stored && "value" in stored
      && typeof stored.name === "string" && names.includes(stored.name)
      && typeof stored.value === "string" && TOKEN.test(stored.value)) {
      return { name: stored.name, value: stored.value };
    }
  } catch {
    // Unreadable storage is the same as no remembered link.
  }
  return null;
}

/** Forget the remembered token once the server has said the link is no longer valid. */
export function forgetVerificationToken(scope: string) {
  try {
    window.sessionStorage.removeItem(storageKey(scope));
  } catch {
    // Nothing was remembered.
  }
}
