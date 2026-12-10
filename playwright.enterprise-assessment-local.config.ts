import { localOnboardingConfig } from "./src/test/local-onboarding-config";

const config = localOnboardingConfig("enterprise-assessment.spec.ts", "CRECY_ENTERPRISE_ASSESSMENT_DB_URL");
if (!config.webServer || Array.isArray(config.webServer)) throw new Error("An isolated assessment app server is required.");

const enterpriseConfig = {
  ...config,
  webServer: {
    ...config.webServer,
    env: { ...config.webServer.env, RENTAL_INQUIRY_RATE_LIMIT_SECRET: "disposable-assessment-playwright-fixture-key" },
  },
};

export default enterpriseConfig;
