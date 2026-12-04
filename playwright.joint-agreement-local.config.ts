import { defineConfig } from "@playwright/test";
import { isAbsolute, resolve } from "node:path";

const appOrigin = "http://localhost:3237";
const api = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://invalid.local");
const database = new URL(process.env.CRECY_JOINT_AGREEMENT_DB_URL ?? "postgresql://invalid.local/test");
const mailbox = process.env.CRECY_JOINT_AGREEMENT_MAILBOX;
const browser = process.env.PLAYWRIGHT_CHROMIUM_PATH;
if (api.protocol !== "http:" || api.hostname !== "127.0.0.1" || !api.port || api.pathname !== "/"
  || api.username || api.password || api.search || api.hash
  || database.protocol !== "postgresql:" || database.hostname !== "127.0.0.1" || !database.port
  || database.pathname !== "/postgres" || database.search || database.hash
  || api.origin !== process.env.CRECY_E2E_SUPABASE_ORIGIN || !process.env.SUPABASE_SECRET_KEY
  || !process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || !mailbox || !isAbsolute(mailbox)) {
  throw new Error("Joint agreement qualification requires a fresh local Auth, PostgreSQL and mailbox fixture.");
}

export default defineConfig({
  testDir: "./e2e-local",
  testMatch: "joint-agreement.spec.ts",
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  use: {
    baseURL: appOrigin,
    headless: true,
    trace: "off",
    screenshot: "off",
    video: "off",
    launchOptions: { ...(browser ? { executablePath: browser } : {}), args: ["--disable-background-networking"] },
  },
  webServer: {
    command: "node node_modules/next/dist/bin/next start -p 3237 -H 127.0.0.1",
    url: appOrigin + "/login",
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      CRECY_DEPLOYMENT_ENV: "test", NEXT_PUBLIC_SITE_URL: appOrigin,
      RESEND_API_KEY: "local-joint-agreement-capture", CRECY_JOINT_AGREEMENT_MAILBOX: mailbox,
      NODE_OPTIONS: `--import=${resolve("scripts/joint-agreement-local-mail.mjs")}`,
    },
  },
});
