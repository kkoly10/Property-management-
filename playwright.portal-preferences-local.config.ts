import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const origin = "http://127.0.0.1:3283";
const local = localOnboardingConfig("portal-preferences.spec.ts", "CRECY_MAINTENANCE_E2E_DB_URL");

export default defineConfig({
  ...local,
  use: { ...local.use, baseURL: origin, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    ...local.webServer,
    command: "node node_modules/next/dist/bin/next start -p 3283 -H 127.0.0.1",
    url: `${origin}/login`,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: origin },
  },
});
