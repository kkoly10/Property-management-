import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const port = 3282;
const baseURL = `http://127.0.0.1:${port}`;
const config = localOnboardingConfig("owner-document-deliveries.spec.ts", "CRECY_MAINTENANCE_E2E_DB_URL");

export default defineConfig({
  ...config,
  use: { ...config.use, baseURL, viewport: { width: 390, height: 844 }, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: `node node_modules/next/dist/bin/next start -p ${port} -H 127.0.0.1`,
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: baseURL },
  },
});
