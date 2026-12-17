import { defineConfig } from "@playwright/test";
import { existsSync, lstatSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const origin = "http://127.0.0.1:3200";
const mailbox = process.env.CRECY_OPERATOR_SIGNUP_MAILBOX;
if (process.env.NEXT_PUBLIC_SITE_URL !== origin || !mailbox || !isAbsolute(mailbox) || existsSync(mailbox)) {
  throw new Error("Build for the exact loopback app origin and provide a fresh private mailbox for the operator signup fixture.");
}
const mailboxDirectory = lstatSync(dirname(mailbox));
if (!mailboxDirectory.isDirectory() || (mailboxDirectory.mode & 0o077) !== 0) {
  throw new Error("Use an owned mode-0700 directory for the synthetic signup mailbox.");
}

const local = localOnboardingConfig("operator-signup-capture.spec.ts", "CRECY_OPERATOR_SIGNUP_E2E_DB_URL");
export default defineConfig({
  ...local,
  use: {
    ...local.use,
    baseURL: origin,
    trace: "off",
    screenshot: "off",
    video: "off",
    launchOptions: { ...local.use?.launchOptions, args: ["--disable-background-networking"] },
  },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3200 -H 127.0.0.1",
    url: `${origin}/login`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      CRECY_DEPLOYMENT_ENV: "test",
      NEXT_PUBLIC_SITE_URL: origin,
      RESEND_API_KEY: "local-operator-signup-capture",
      CRECY_OPERATOR_SIGNUP_MAILBOX: mailbox,
      NODE_OPTIONS: `--import=${resolve("scripts/operator-signup-local-mail.mjs")}`,
    },
  },
});
