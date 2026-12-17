import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

const messages = {
  setup: "Connect the application database to review assessment requests.",
  forbidden: "Only authorized platform staff can access enterprise assessments.",
  not_found: "This assessment is unavailable to your account.",
  error: "Refresh to try loading assessments again.",
};

export function AssessmentAccessState({
  mode, returnTo,
}: { mode: keyof typeof messages | "mfa"; returnTo: string }) {
  if (mode === "mfa") {
    return (
      <Alert variant="warning">
        <AlertTitle>Verify with MFA</AlertTitle>
        <AlertDescription className="space-y-2">
          <p>Business contact details require an additional security check.</p>
          <Button asChild size="sm"><Link href={`/settings/security/mfa?returnTo=${encodeURIComponent(returnTo)}`}>Verify with MFA</Link></Button>
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <Alert variant={mode === "setup" ? "info" : "destructive"}>
      <AlertTitle>Assessments unavailable</AlertTitle>
      <AlertDescription>{messages[mode]}</AlertDescription>
    </Alert>
  );
}
