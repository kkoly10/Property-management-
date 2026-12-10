import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const app = new URL(process.env.CRECY_RESERVATION_RELEASE_E2E_ORIGIN ?? "http://127.0.0.1:3242");
if (app.protocol !== "http:" || app.hostname !== "127.0.0.1" || !app.port || app.href !== `${app.origin}/`) {
  throw new Error("Reservation release qualification requires a disposable loopback app.");
}
const local = localOnboardingConfig("reservation-release.spec.ts", "CRECY_RESERVATION_RELEASE_E2E_DB_URL");

export default defineConfig({
  ...local,
  timeout: 180_000,
  outputDir: process.env.CRECY_RESERVATION_RELEASE_E2E_OUTPUT ?? "test-results/reservation-release-local",
  use: { ...local.use, baseURL: app.origin, trace: "off", screenshot: "off", video: "off" },
  webServer: {
    command: `node node_modules/next/dist/bin/next start -p ${app.port} -H 127.0.0.1`,
    url: `${app.origin}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: { CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: app.origin },
  },
});
