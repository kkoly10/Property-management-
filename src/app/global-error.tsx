"use client";

import { useEffect } from "react";
import { FallbackPage } from "@/components/app/fallback-page";
import { Button } from "@/components/ui/button";
import "./globals.css";

/**
 * Shown only when the root layout itself fails, so it replaces that layout: it brings its own
 * <html>, <body>, styles and <title> (metadata exports are not supported here). Without a host
 * reading it falls back to the default Crecy colours, which is acceptable for a page this rare.
 */
export default function GlobalError({ error, unstable_retry }: {
  error: Error & { digest?: string };
  unstable_retry: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en">
      <body className="antialiased">
        <title>Something went wrong · Crecy</title>
        <FallbackPage
          code="Error"
          title="Something went wrong"
          description="Crecy didn't load. Nothing you saved was changed. Try again in a moment."
          spanish="Crecy no se cargó. No se cambió nada de lo que guardaste. Vuelve a intentarlo en un momento."
        >
          <Button type="button" onClick={() => unstable_retry()}>Try again</Button>
          {/* A full page load: the root layout failed, so client-side navigation cannot be trusted. */}
          <Button type="button" variant="outline" onClick={() => window.location.assign("/")}>Go to the home page</Button>
        </FallbackPage>
      </body>
    </html>
  );
}
