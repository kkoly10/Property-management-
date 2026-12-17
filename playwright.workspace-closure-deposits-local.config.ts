import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const origin = "http://127.0.0.1:3256";
const local = localOnboardingConfig("workspace-closure-deposits.spec.ts", "CRECY_WORKSPACE_CLOSURE_DEPOSITS_E2E_DB_URL");

export default defineConfig({
  ...local,
  use: { ...local.use, baseURL: origin, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3256 -H 127.0.0.1",
    url: origin + "/login",
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: origin },
  },
});
