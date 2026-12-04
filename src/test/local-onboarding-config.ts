import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";

export const localOnboardingOrigin = "http://127.0.0.1:3227";

export function localOnboardingConfig(testMatch: string | string[], databaseVariable: string) {
  const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
  const database = new URL(process.env[databaseVariable] ?? "postgresql://invalid.local/test");
  if (api.hostname !== "127.0.0.1" || api.protocol !== "http:" || !api.port || api.pathname !== "/"
    || api.username || api.password || api.search || api.hash
    || database.hostname !== "127.0.0.1" || database.protocol !== "postgresql:" || !database.port
    || database.pathname !== "/postgres" || database.search || database.hash
    || process.env.CRECY_E2E_SUPABASE_ORIGIN !== api.origin
    || !process.env.SUPABASE_SECRET_KEY || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
    throw new Error(`Local onboarding qualification requires a disposable loopback Supabase API and database (${databaseVariable}).`);
  }

  const chromium = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  return defineConfig({
    testDir: "./e2e-local",
    testMatch,
    workers: 1,
    timeout: 120_000,
    expect: { timeout: 15_000 },
    use: {
      baseURL: localOnboardingOrigin,
      headless: true,
      launchOptions: chromium && existsSync(chromium) ? { executablePath: chromium } : {},
    },
    webServer: {
      command: "node node_modules/next/dist/bin/next start -p 3227 -H 127.0.0.1",
      url: `${localOnboardingOrigin}/login`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: localOnboardingOrigin },
    },
  });
}
