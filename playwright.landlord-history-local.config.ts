import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const app = "http://127.0.0.1:3285";
const local = localOnboardingConfig("landlord-rental-history.spec.ts", "CRECY_LANDLORD_HISTORY_E2E_DB_URL");

export default defineConfig({
  ...local,
  outputDir: process.env.CRECY_LANDLORD_HISTORY_E2E_OUTPUT ?? "test-results/landlord-history-local",
  use: { ...local.use, baseURL: app, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3285 -H 127.0.0.1",
    url: `${app}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: app },
  },
});
