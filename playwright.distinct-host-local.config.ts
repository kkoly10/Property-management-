import { defineConfig } from "@playwright/test";

const origins = {
  NEXT_PUBLIC_MARKETING_ORIGIN: "https://crecy-routing.test",
  NEXT_PUBLIC_SITE_URL: "https://app.crecy-routing.test",
  NEXT_PUBLIC_OWNER_ORIGIN: "https://owner.crecy-routing.test",
  NEXT_PUBLIC_RENTALS_ORIGIN: "https://rent.crecy-routing.test",
  NEXT_PUBLIC_LIVING_ROOT_DOMAIN: "crecy-living.test",
};
const credentials = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY", "STRIPE_SECRET_KEY", "RESEND_API_KEY"];
if (credentials.some((key) => Boolean(process.env[key])) || Object.entries(origins).some(([key, value]) => process.env[key] !== value)) {
  throw new Error("Distinct-host qualification requires a standalone local preview built with the synthetic origins and no provider credentials.");
}

export default defineConfig({
  testDir: "./e2e-local",
  testMatch: "distinct-host-routing.spec.ts",
  workers: 1,
  timeout: 90_000,
  use: { trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3243 -H 127.0.0.1",
    url: "http://127.0.0.1:3243/login",
    reuseExistingServer: false,
    timeout: 120_000,
    env: { ...origins, CRECY_DEPLOYMENT_ENV: "test", NEXT_TELEMETRY_DISABLED: "1" },
  },
});
