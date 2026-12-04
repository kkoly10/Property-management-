import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const config = localOnboardingConfig("management-agreement.spec.ts", "CRECY_MANAGEMENT_AGREEMENT_E2E_DB_URL");
const baseURL = "http://127.0.0.1:3184";

export default defineConfig({
  ...config,
  use: { ...config.use, baseURL, actionTimeout: 15_000, navigationTimeout: 20_000, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3184 -H 127.0.0.1",
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: baseURL },
  },
});
