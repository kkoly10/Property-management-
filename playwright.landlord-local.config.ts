import { localOnboardingConfig } from "./src/test/local-onboarding-config";

export default localOnboardingConfig(
  ["landlord-first-use.spec.ts", "landlord-workspace-resume.spec.ts"],
  "CRECY_LANDLORD_E2E_DB_URL",
);
