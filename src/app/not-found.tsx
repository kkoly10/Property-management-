import Link from "next/link";
import { FallbackPage } from "@/components/app/fallback-page";
import { Button } from "@/components/ui/button";

/**
 * Every unmatched URL and every `notFound()` without a closer boundary lands here, on every host.
 * "/" is the right way out everywhere: each host's proxy sends it to that surface's own start page.
 */
export default function NotFound() {
  return (
    <FallbackPage
      code="404"
      // Same sentence as the Next.js default 404, which the e2e suites assert on.
      title="This page could not be found."
      description="The link may be old, or the page may have moved or been removed. Check the address, or start again from the home page."
      spanish="No encontramos esta página. Revisa la dirección o vuelve a la página de inicio."
    >
      <Button asChild><Link href="/">Go to the home page</Link></Button>
    </FallbackPage>
  );
}
