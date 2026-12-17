import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const config = localOnboardingConfig("rental-conversation-connected.spec.ts", "CRECY_MAINTENANCE_E2E_DB_URL");
const baseURL = "http://localhost:3189";

export default defineConfig({
  ...config,
  retries: 0,
  use: { ...config.use, baseURL, actionTimeout: 15_000, navigationTimeout: 20_000, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3189 -H localhost",
    url: `${baseURL}/inquiries/conversation`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: baseURL },
  },
});
