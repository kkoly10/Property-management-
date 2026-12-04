import { createHmac } from "node:crypto";
import { expect, test } from "@playwright/test";
import { connectedSupabaseOrigin } from "../src/test/connected-target";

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

test("synthetic platform actor enrolls MFA and opens and ends audited local support @external", async ({ page, baseURL }) => {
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
  await page.getByLabel("Support reason (required, audited)").fill("Local synthetic release qualification");
  await page.getByLabel("Session length").selectOption("15");
  await open.click();
  await expect(page.getByText(/Support session active for/)).toBeVisible();
  await expect(page.getByText("Sanitized diagnostics · read-only", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Overview" })).toBeVisible();
  await expect(page.getByText(process.env.E2E_EMAIL!, { exact: true })).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("button", { name: "End session" })).toBeVisible();
  await page.getByRole("button", { name: "End session" }).click();
  await expect(open).toBeVisible();
  await expect(page.getByText(/Support session active for/)).toHaveCount(0);
  await expect(page.getByText("Sanitized diagnostics · read-only", { exact: true })).toHaveCount(0);
});
