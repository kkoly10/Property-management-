import { Suspense } from "react";
import { Wordmark } from "@/components/brand/wordmark";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { OnboardingSteps } from "@/components/onboarding/onboarding-steps";
import { getSetupOrganization, getWorkspaceSetup } from "@/lib/organization/setup";

export default async function OnboardingLayout({ children }: { children: React.ReactNode }) {
  const context = await getSetupOrganization();
  const active = context.state === "active" ? context.active : null;
  const selfManaging = active?.customerPath === "self_managing";
  const setup = active ? await getWorkspaceSetup(active.organizationId, selfManaging) : null;
  return (
    <main className="min-h-screen">
      <header className="border-b bg-card"><div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-5"><Wordmark /><SignOutButton /></div></header>
      <div className="mx-auto grid max-w-6xl gap-10 px-5 py-10 lg:grid-cols-[240px_minmax(0,680px)] lg:py-14">
        <Suspense>
          <OnboardingSteps hasOrganization={Boolean(active)} hasBook={setup?.mode === "ready" && setup.hasBook}
            hasInventory={setup?.mode === "ready" && setup.hasInventory} selfManaging={selfManaging} />
        </Suspense>
        <section>{children}</section>
      </div>
    </main>
  );
}
