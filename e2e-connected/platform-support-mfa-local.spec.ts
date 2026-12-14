import { createHmac } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { connectedSupabaseOrigin } from "../src/test/connected-target";
import { supportExpectedActorHeader } from "../src/lib/validation/platform-support";

const org = process.env.E2E_ORG_ID;
const email = process.env.E2E_PLATFORM_EMAIL;
const password = process.env.E2E_PLATFORM_PASSWORD;
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);

test.skip(process.env.E2E_LOCAL_TOTP !== "1", "Enable TOTP in a fresh local Supabase stack and set E2E_LOCAL_TOTP=1.");
test.use({ screenshot: "off", trace: "off" });

function authenticatorCode(secret: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const encoded = secret.trim().toUpperCase().replace(/=+$/, "");
  if (!/^[A-Z2-7]{16,}$/.test(encoded)) throw new Error("Invalid enrollment secret format.");

  const key = Buffer.alloc(Math.floor(encoded.length * 5 / 8));
  let bits = 0;
  let pending = 0;
  let position = 0;
  for (const char of encoded) {
    pending = (pending << 5) | alphabet.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      key[position++] = pending >>> bits;
    }
  }

  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hmac = createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  return String((hmac.readUInt32BE(offset) & 0x7fff_ffff) % 1_000_000).padStart(6, "0");
}

async function interruptSupportResponse(page: Page, path: string, status: number) {
  const requests: { body: string | null; key: string; actor: string }[] = [];
  const receipts: { supportSessionId: string; organizationId: string; status: string }[] = [];
  await page.route(path, async (route) => {
    const request = route.request();
    requests.push({ body: request.postData(), key: request.headers()["idempotency-key"], actor: request.headers()[supportExpectedActorHeader] });
    const response = await route.fetch();
    expect(response.status()).toBe(status);
    receipts.push(await response.json());
    if (requests.length === 1) {
      await route.fulfill({ status: 502, json: { error: "Synthetic gateway response after commit" } });
      return;
    }
    if (requests.length === 2) {
      await route.fulfill({ response, json: { ...receipts[1], organizationId: "00000000-0000-4000-8000-000000000001" } });
      return;
    }
    await route.fulfill({ response });
  });
  return () => {
    expect(requests).toHaveLength(3);
    expect(requests[0].key).toMatch(/^[0-9a-f-]{36}$/);
    expect(requests[0].actor).toMatch(/^[0-9a-f-]{36}$/);
    expect(requests).toEqual(Array.from({ length: 3 }, () => requests[0]));
    expect(receipts).toEqual(Array.from({ length: 3 }, () => receipts[0]));
    expect(receipts[0].organizationId).toBe(org);
    return receipts[0];
  };
}

test("synthetic platform actor enrolls MFA and recovers audited local support commands @external", async ({ page, baseURL }) => {
  const target = new URL(connectedSupabaseOrigin(process.env));
  expect(loopbackHosts.has(target.hostname) && loopbackHosts.has(new URL(baseURL!).hostname),
    "The synthetic enrollment journey requires a loopback app and Supabase instance.").toBe(true);
  expect(Boolean(org && email && password), "Seed the disposable platform actor and target workspace before running.").toBe(true);

  const path = `/platform/${org}`;
  await page.goto(`/login?next=${encodeURIComponent(path)}`);
  await page.locator("#email").fill(email!);
  await page.locator("#password").fill(password!);
  await page.getByRole("button", { name: /^sign in$/i }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.goto(path);
  await page.getByRole("link", { name: "Verify with MFA" }).click();
  await page.getByRole("button", { name: "Set up authenticator" }).click();
  await expect(page.getByRole("heading", { name: "Scan this QR code" })).toBeVisible();
  const secret = await page.getByText("Can't scan?", { exact: true }).locator("..").locator("p").last().textContent();
  if (!secret) throw new Error("The MFA enrollment secret was not rendered.");
  await page.getByLabel("Six-digit code").fill(authenticatorCode(secret));
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await expect(page.getByRole("heading", { name: "Identity verified" })).toBeVisible();
  await page.getByRole("button", { name: "Continue", exact: true }).click();

  const open = page.getByRole("button", { name: "Open audited support session" });
  await expect(open).toBeVisible();
  const opened = await interruptSupportResponse(page, "**/api/v1/platform/support-sessions", 201);
  await page.getByLabel("Support reason (required, audited)").fill("Local synthetic release qualification");
  await page.getByLabel("Session length").selectOption("15");
  await open.click();
  await expect(page.getByText("Support session opening unconfirmed")).toBeVisible();
  await expect(page.getByLabel("Support reason (required, audited)")).toBeDisabled();
  await expect(page.getByLabel("Session length")).toBeDisabled();
  const retryOpen = page.getByRole("button", { name: "Retry opening support session" });
  await Promise.all([page.waitForResponse((response) => response.url().endsWith("/support-sessions")), retryOpen.click()]);
  await expect(retryOpen).toBeEnabled();
  await retryOpen.click();
  await expect(page.getByText(/Support session active for/)).toBeVisible();
  const original = opened();
  await expect(page.getByText("Sanitized diagnostics · read-only", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Overview" })).toBeVisible();
  await expect(page.getByText(process.env.E2E_EMAIL!, { exact: true })).toHaveCount(0);
  await page.reload();
  const ended = await interruptSupportResponse(page, `**/api/v1/platform/support-sessions/${original.supportSessionId}/end`, 200);
  await expect(page.getByRole("button", { name: "End session" })).toBeVisible();
  await page.getByRole("button", { name: "End session" }).click();
  await expect(page.getByText(/Support session closure unconfirmed/)).toBeVisible();
  const retryEnd = page.getByRole("button", { name: "Retry ending session" });
  await Promise.all([page.waitForResponse((response) => response.url().endsWith(`/${original.supportSessionId}/end`)), retryEnd.click()]);
  await expect(retryEnd).toBeEnabled();
  await retryEnd.click();
  await expect(open).toBeVisible();
  expect(ended()).toMatchObject({ supportSessionId: original.supportSessionId, status: "ended" });
  await expect(page.getByText(/Support session active for/)).toHaveCount(0);
  await expect(page.getByText("Sanitized diagnostics · read-only", { exact: true })).toHaveCount(0);
  await test.info().attach("local-support-exact-receipt", {
    body: JSON.stringify({ organizationId: original.organizationId, supportSessionId: original.supportSessionId, openedAndEnded: true }),
    contentType: "application/json",
  });
});
