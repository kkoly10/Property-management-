import type { ReactNode } from "react";
import { Wordmark } from "@/components/brand/wordmark";

/**
 * The frame shared by the 404 and error pages.
 *
 * These pages render on every host (marketing, operator app, Crecy Living, owner portal, rentals),
 * so nothing here may assume a surface: colours come from the `data-crecy-surface` the root layout
 * already set for the host, links are relative, and there is no navigation that only one product has.
 * It has no hooks and no server-only imports, so the client error boundaries can use it too.
 */
export function FallbackPage({ code, title, description, spanish, children }: {
  code: string;
  title: string;
  description: string;
  /** A one-line Spanish summary, because Crecy Living and the Mexican market read Spanish. */
  spanish: string;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[var(--surface-canvas)] gutter-5 py-12">
      <div className="w-full max-w-md rounded-2xl border bg-card p-8 text-center shadow-sm sm:p-10">
        <Wordmark className="mx-auto max-w-[7.5rem]" />
        <p className="mt-8 font-mono text-xs font-semibold uppercase tracking-[0.14em] text-primary">{code}</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-[-0.03em] text-foreground">{title}</h1>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">{description}</p>
        <p lang="es-MX" className="mt-2 text-sm leading-6 text-muted-foreground">{spanish}</p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">{children}</div>
      </div>
    </main>
  );
}
