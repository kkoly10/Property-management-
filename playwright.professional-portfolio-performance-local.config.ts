import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";
import { professionalPortfolioOrigin as baseURL } from "./e2e-local/professional-portfolio-browser-fixture";

const config = localOnboardingConfig("professional-portfolio-performance.spec.ts", "CRECY_PROFESSIONAL_PERFORMANCE_E2E_DB_URL");

export default defineConfig({
  ...config,
  timeout: 210_000,
  use: { ...config.use, baseURL, viewport: { width: 1440, height: 900 }, actionTimeout: 15_000,
    navigationTimeout: 20_000, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3273 -H 127.0.0.1",
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: baseURL },
  },
});
