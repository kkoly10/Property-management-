import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const app = new URL(process.env.CRECY_DIRECT_RESIDENT_E2E_ORIGIN ?? "http://127.0.0.1:3245");
if (app.protocol !== "http:" || app.hostname !== "127.0.0.1" || !app.port || app.href !== `${app.origin}/`) {
  throw new Error("Direct resident qualification requires a disposable loopback app.");
}
const local = localOnboardingConfig("direct-resident-invitation.spec.ts", "CRECY_DIRECT_RESIDENT_E2E_DB_URL");
process.env.NEXT_PUBLIC_SITE_URL = app.origin;

export default defineConfig({
  ...local,
  tsconfig: "./e2e-local/tsconfig.direct-resident-invitation.json",
  outputDir: process.env.CRECY_DIRECT_RESIDENT_E2E_OUTPUT ?? "test-results/direct-resident-local",
  use: { ...local.use, baseURL: app.origin, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: `node node_modules/next/dist/bin/next start -p ${app.port} -H 127.0.0.1`,
    url: `${app.origin}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: app.origin },
  },
});
