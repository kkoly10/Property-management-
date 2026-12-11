import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const baseURL = "http://127.0.0.1:3265";
const local = localOnboardingConfig("staff-invitation.spec.ts", "CRECY_MAINTENANCE_E2E_DB_URL");
process.env.NEXT_PUBLIC_SITE_URL = baseURL;

export default defineConfig({
  ...local,
  tsconfig: "./e2e-local/tsconfig.invitation-tests.json",
  outputDir: process.env.CRECY_STAFF_INVITATION_E2E_OUTPUT ?? "test-results/staff-invitation-local",
  use: { ...local.use, baseURL, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3265 -H 127.0.0.1",
    url: `${baseURL}/login`, reuseExistingServer: false, timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: baseURL },
  },
});
