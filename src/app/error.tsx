"use client";

import Link from "next/link";
import { useEffect } from "react";
import { FallbackPage } from "@/components/app/fallback-page";
import { Button } from "@/components/ui/button";

/**
 * The last error boundary inside the root layout. Segment-level `error.tsx` files still win where
 * they exist; this catches everything else on every host.
 *
 * The error's message is never shown: in production a server error arrives as a generic message
 * plus a digest, and a client error message is written for developers. The digest is logged so it
 * can be matched to the server log, but a person is not asked to read or copy it.
 */
export default function RootError({ error, unstable_retry }: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <FallbackPage
      code="Error"
      title="Something went wrong"
      description="This page didn't load. Nothing you saved was changed. Try again, or go back to the home page."
      spanish="Esta página no se cargó. No se cambió nada de lo que guardaste. Vuelve a intentarlo o regresa a la página de inicio."
    >
      <Button type="button" onClick={() => unstable_retry()}>Try again</Button>
      <Button asChild variant="outline"><Link href="/">Go to the home page</Link></Button>
    </FallbackPage>
  );
}
