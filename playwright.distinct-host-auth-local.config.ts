import { defineConfig } from "@playwright/test";
import { distinctAuthEnvironment } from "./e2e-local/distinct-host-auth-fixture";
import { distinctAuthOrigins, distinctAuthRendererPort } from "./e2e-local/distinct-host-auth-renderer.mjs";

// Opt-in. Use the existing disposable strict Supabase fixture after its finalized owner statement
// test. Build this exact source with that stack's NEXT_PUBLIC_SUPABASE_* and distinctAuthOrigins.
// Normal loopback and disconnected builds use different inlined values and cannot be reused here.
// Pass the archived Git SHA and .next/BUILD_ID through CRECY_DISTINCT_AUTH_{REVISION,BUILD_ID}.
// Run from a clean scratch archive with the same local stack, SUPABASE_SECRET_KEY, and the
// E2E_EMAIL, E2E_OWNER_EMAIL, and E2E_RESIDENT_EMAIL from its seeder. Use no dotenv files.
// The renderer owns only loopback :3243. Chromium reaches it through temporary loopback TLS.
distinctAuthEnvironment();

export default defineConfig({
  testDir: "./e2e-local",
  testMatch: "distinct-host-auth.spec.ts",
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: { trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: "node e2e-local/distinct-host-auth-renderer.mjs",
    url: `http://127.0.0.1:${distinctAuthRendererPort}/_crecy_distinct_auth_ready`,
    reuseExistingServer: false,
    timeout: 120_000,
    stdout: "ignore",
    stderr: "ignore",
    env: { ...distinctAuthOrigins, CRECY_DEPLOYMENT_ENV: "test", NEXT_TELEMETRY_DISABLED: "1" },
  },
});
