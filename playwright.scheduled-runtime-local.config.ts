import { defineConfig } from "@playwright/test";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const baseURL = "http://127.0.0.1:3266";
const secret = process.env.CRECY_CRON_E2E_SECRET;
const revision = process.env.CRECY_CRON_E2E_REVISION;
const providerVariables = [
  "CRECY_NOTIFICATION_RELAY_URL", "RESEND_API_KEY", "CRECY_DOCUMENT_SCAN_RELAY_URL", "CLOUDMERSIVE_API_KEY",
  "CRECY_VERCEL_SCAN_SNAPSHOT_ID", "CRECY_VERCEL_SCAN_AUTO_REFRESH", "CRECY_SAAS_STRIPE_SECRET_KEY", "STRIPE_SECRET_KEY",
  "CRECY_RENTAL_EVIDENCE_ENABLED", "CRECY_RENTAL_EVIDENCE_PURGE_ENABLED",
];
if (!secret || !/^[a-f0-9]{64}$/.test(secret) || !revision || !/^[a-f0-9]{40}$/.test(revision)
  || providerVariables.some((name) => Boolean(process.env[name]))) {
  throw new Error("Scheduled runtime qualification needs a synthetic credential, exact source revision, and no provider configuration.");
}

const config = localOnboardingConfig("scheduled-runtime.spec.ts", "CRECY_MAINTENANCE_E2E_DB_URL");
export default defineConfig({
  ...config,
  use: { ...config.use, baseURL },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3266 -H 127.0.0.1",
    url: `${baseURL}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: baseURL, CRON_SECRET: secret,
      VERCEL_GIT_COMMIT_SHA: revision, VERCEL_DEPLOYMENT_ID: "dpl_localRuntimeQualification",
    },
  },
});
