import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const origin = "http://localhost:3253";
const local = localOnboardingConfig("portfolio-archive.spec.ts", "CRECY_PORTFOLIO_ARCHIVE_E2E_DB_URL");

export default defineConfig({
  ...local,
  use: { ...local.use, baseURL: origin, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3253 -H localhost",
    url: `${origin}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: origin },
  },
});
