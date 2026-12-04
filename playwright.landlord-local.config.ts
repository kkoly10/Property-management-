import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

const origin = "http://127.0.0.1:3227";
const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
const database = new URL(process.env.CRECY_LANDLORD_E2E_DB_URL ?? "postgresql://invalid.local/test");
if (api.hostname !== "127.0.0.1" || api.protocol !== "http:" || !api.port
  || database.hostname !== "127.0.0.1" || database.protocol !== "postgresql:" || !database.port
  || process.env.CRECY_E2E_SUPABASE_ORIGIN !== api.origin
  || !process.env.SUPABASE_SECRET_KEY || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
  throw new Error("The landlord first-use qualification requires an explicitly selected disposable loopback Supabase stack and database.");
}

const chromium = process.env.PLAYWRIGHT_CHROMIUM_PATH;
export default defineConfig({
  testDir: "./e2e-local",
  testMatch: "landlord-first-use.spec.ts",
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: origin,
    headless: true,
    launchOptions: chromium && existsSync(chromium) ? { executablePath: chromium } : {},
  },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3227 -H 127.0.0.1",
    url: `${origin}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: origin },
  },
});
