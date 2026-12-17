import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

// Enable TOTP enrollment and verification in the disposable Supabase Auth instance.
const origin = "http://127.0.0.1:3247";
const local = localOnboardingConfig("workspace-privacy-queue.spec.ts", "CRECY_WORKSPACE_PRIVACY_E2E_DB_URL");

export default defineConfig({
  ...local,
  use: { ...local.use, baseURL: origin, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3247 -H 127.0.0.1",
    url: `${origin}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: origin },
  },
});
