import Link from "next/link";
import type { Metadata } from "next";
import { Section } from "@/components/marketing/sections";
import { marketingMetadata } from "@/lib/marketing/metadata";
import { AssessmentForm } from "./assessment-form";

export const metadata: Metadata = marketingMetadata({
  title: "Request an implementation assessment",
  description: "Tell Crecy about your portfolio, current system and migration scope for an assisted implementation review.",
  path: "/enterprise",
});

export default function EnterpriseAssessmentPage() {
  return (
    <Section className="!py-14 sm:!py-20">
      <div className="grid gap-12 lg:grid-cols-[0.8fr_1.2fr] lg:items-start">
        <div className="max-w-lg space-y-5">
          <h1 className="text-[clamp(2.5rem,5vw,4.6rem)] font-normal leading-[0.98] tracking-[-0.055em]">
            Request an implementation assessment
          </h1>
          <p className="text-lg leading-relaxed text-muted-foreground">
            Share the size of your portfolio, how you operate today, and what needs to move. Crecy can use
            this information to assess migration, accounting setup, and rollout scope.
          </p>
          <p className="border-t pt-4 text-sm leading-6 text-muted-foreground">
            Use your business contact details. Keep resident records, bank details, and tax identifiers
            out of this request. See the <Link href="/legal" className="underline underline-offset-4">legal center</Link> for
            Crecy’s privacy information.
          </p>
          <Link href="/pricing" className="text-sm font-medium underline underline-offset-4">Compare self-service plans</Link>
        </div>
        <AssessmentForm />
      </div>
    </Section>
  );
}
