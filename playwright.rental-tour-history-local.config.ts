import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const config = localOnboardingConfig("rental-tour-history.spec.ts", "CRECY_MAINTENANCE_E2E_DB_URL");
const origin = "http://127.0.0.1:3278";

export default defineConfig({
  ...config,
  use: { ...config.use, baseURL: origin },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3278 -H 127.0.0.1",
    url: `${origin}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: origin },
  },
});
