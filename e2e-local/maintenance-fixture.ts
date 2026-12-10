import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import { prepareMaintenancePostgresFixture } from "../scripts/maintenance-postgres-fixture.mjs";

const databaseUrl = process.env.CRECY_MAINTENANCE_E2E_DB_URL!;
const apiOrigin = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
const identityLabels = ["admin", "operator", "other-staff", "owner-a", "owner-b", "resident"];

export function localSql(url: string, statement: string) {
  if (url !== databaseUrl || new URL(url).hostname !== "127.0.0.1" || new URL(apiOrigin).hostname !== "127.0.0.1"
    || new URL(apiOrigin).origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN) {
    throw new Error("Maintenance qualification requires its selected disposable loopback stack.");
  }
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("PG")) delete env[key];
  }
  const result = spawnSync(psql, ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", url, "-f", "-"], {
    env, input: statement, encoding: "utf8", timeout: 15_000,
  });
  if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || "no response"}`);
  return result.stdout.trim();
}

export async function signIn(page: Page, email: string, password: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Work email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${next}$`));
}

export async function prepareLocalMaintenance({ withCoResident = false, successorRole = "property_manager" }: {
  withCoResident?: boolean;
  successorRole?: "property_manager" | "maintenance_coordinator";
} = {}) {
  const read = <T>(expression: string) => JSON.parse(localSql(databaseUrl, expression)) as T;
  expect(localSql(databaseUrl, "show server_version;")).toMatch(/^17\./);
  const service = createClient(apiOrigin, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
  const nonce = randomUUID().slice(0, 12);
  const password = `fixture-${randomUUID()}`;
  const identities = [];
  for (const label of withCoResident ? [...identityLabels, "co-resident"] : identityLabels) {
    const email = `${label}-${nonce}@example.invalid`;
    const result = await service.auth.admin.createUser({ email, password, email_confirm: true });
    if (!result.data.user?.email_confirmed_at || result.error) throw new Error(`Could not create the confirmed local identity ${label}.`);
    identities.push({ id: result.data.user.id, email });
  }

  const fixture = prepareMaintenancePostgresFixture(localSql, databaseUrl, identities, { successorRole });
  return { ...fixture, read, password, nonce, identities, databaseUrl };
}
