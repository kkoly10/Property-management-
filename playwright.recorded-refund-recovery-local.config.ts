import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const config = localOnboardingConfig("recorded-refund-recovery.spec.ts", "CRECY_MAINTENANCE_E2E_DB_URL");
const port = 3284;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  ...config,
  use: { ...config.use, baseURL, actionTimeout: 15_000, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: `node node_modules/next/dist/bin/next start -p ${port} -H 127.0.0.1`,
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: baseURL },
  },
});
