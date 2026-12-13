import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

export const professionalPortfolioOrigin = "http://127.0.0.1:3273";
export const quote = (value: string) => "'" + value.replaceAll("'", "''") + "'";

export function localProfessionalPortfolio(databaseVariable: string) {
  const database = new URL(process.env[databaseVariable] ?? "postgresql://invalid.local/test");
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
  const secret = process.env.SUPABASE_SECRET_KEY;
  if (database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || !database.port || database.pathname !== "/postgres"
    || database.search || database.hash || api.protocol !== "http:" || api.hostname !== "127.0.0.1" || !api.port || api.pathname !== "/"
    || api.username || api.password || api.search || api.hash || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN || !secret) {
    throw new Error("Professional portfolio qualification requires its disposable loopback database and API.");
  }
  const psql = process.env.CRECY_TEST_POSTGRES_BIN ? resolve(process.env.CRECY_TEST_POSTGRES_BIN, "psql") : "psql";
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (name.startsWith("PG")) delete env[name];
  const args = ["-XqAt", "-v", "ON_ERROR_STOP=1", "-d", database.href, "-f", "-"];
  const localAdmin = createClient(api.origin, secret, { auth: { persistSession: false } });

  function execute(statement: string) {
    const result = spawnSync(psql, args, { env, input: statement, encoding: "utf8", timeout: 30_000 });
    if (result.status !== 0) throw new Error(`Disposable PostgreSQL command failed: ${result.stderr?.trim() || result.error?.message || "no response"}`);
    return result.stdout.trim();
  }

  async function createActors(purpose: string) {
    const nonce = randomUUID().slice(0, 8);
    const password = `fixture-${randomUUID()}`;
    const actors: { id: string; email: string }[] = [];
    for (const name of ["admin", "assigned-manager", "owner-a", "owner-b", "owner-c"]) {
      const email = `${purpose}-${name}-${nonce}@example.invalid`;
      const result = await localAdmin.auth.admin.createUser({ email, password, email_confirm: true });
      if (result.error || !result.data.user?.email_confirmed_at) throw new Error(`Could not create synthetic identity ${name}.`);
      actors.push({ id: result.data.user.id, email });
    }
    return { nonce, password, actors };
  }

  return {
    localAdmin, createActors, execute,
    connect: () => spawn(psql, args, { env, stdio: ["pipe", "pipe", "pipe"] }),
    asUser: (actor: string, statement: string) => execute(`set role authenticated; set request.jwt.claim.sub=${quote(actor)};
      set request.jwt.claim.aal='aal2'; set request.jwt.claims=${quote(JSON.stringify({ sub: actor, aal: "aal2" }))};
      ${statement}`),
    asService: (statement: string) => execute(`set role service_role; ${statement}`),
  };
}

export async function signInProfessionalOperator(page: Page, email: string, password: string, next: string) {
  await page.goto(`/login?next=${encodeURIComponent(next)}`);
  await page.locator("#email").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/login"));
  await page.goto(next);
}
