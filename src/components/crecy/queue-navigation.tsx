import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { AuthEntryLocale } from "@/lib/auth/entry-locale";

export function QueueFilters({
  path, view, filters, locale,
}: {
  path: string;
  view: string;
  filters: ReadonlyArray<{ value: string; label: string }>;
  locale?: AuthEntryLocale;
}) {
  const spanish = locale === "es-MX";
  const localeQuery = spanish ? { lang: locale } : {};
  return (
    <nav aria-label={spanish ? "Filtros de la lista" : "Queue filters"} className="flex flex-wrap gap-2">
      {filters.map((filter) => (
        <Button key={filter.value} asChild size="sm" variant={view === filter.value ? "default" : "outline"}>
          <Link href={{ pathname: path, query: { view: filter.value, ...localeQuery } }} aria-current={view === filter.value ? "page" : undefined}>
            {filter.label}
          </Link>
        </Button>
      ))}
    </nav>
  );
}

export function QueuePagination({
  path, view, afterId, nextId, locale,
}: {
  path: string;
  view: string;
  afterId: string | null;
  nextId: string | null;
  locale?: AuthEntryLocale;
}) {
  if (!afterId && !nextId) return null;
  const spanish = locale === "es-MX";
  const query = spanish ? { view, lang: locale } : { view };
  return (
    <nav aria-label={spanish ? "Páginas" : "Queue pages"} className="flex flex-wrap gap-2 px-5 py-4">
      {afterId ? (
        <Button size="sm" variant="outline" asChild>
          <Link href={{ pathname: path, query }}>{spanish ? "Primera página" : "First page"}</Link>
        </Button>
      ) : null}
      {nextId ? (
        <Button size="sm" variant="outline" asChild>
          <Link rel="next" href={{ pathname: path, query: { ...query, after: view + "." + nextId } }}>
            {spanish ? "Página siguiente" : "Next page"}
          </Link>
        </Button>
      ) : null}
    </nav>
  );
}
