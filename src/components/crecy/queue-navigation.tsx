import Link from "next/link";
import { Button } from "@/components/ui/button";

export function QueueFilters({
  path, view, filters,
}: {
  path: string;
  view: string;
  filters: ReadonlyArray<{ value: string; label: string }>;
}) {
  return (
    <nav aria-label="Queue filters" className="flex flex-wrap gap-2">
      {filters.map((filter) => (
        <Button key={filter.value} asChild size="sm" variant={view === filter.value ? "default" : "outline"}>
          <Link href={{ pathname: path, query: { view: filter.value } }} aria-current={view === filter.value ? "page" : undefined}>
            {filter.label}
          </Link>
        </Button>
      ))}
    </nav>
  );
}

export function QueuePagination({
  path, view, afterId, nextId,
}: {
  path: string;
  view: string;
  afterId: string | null;
  nextId: string | null;
}) {
  if (!afterId && !nextId) return null;
  return (
    <nav aria-label="Queue pages" className="flex flex-wrap gap-2 px-5 py-4">
      {afterId ? (
        <Button size="sm" variant="outline" asChild>
          <Link href={{ pathname: path, query: { view } }}>First page</Link>
        </Button>
      ) : null}
      {nextId ? (
        <Button size="sm" variant="outline" asChild>
          <Link rel="next" href={{ pathname: path, query: { view, after: view + "." + nextId } }}>Next page</Link>
        </Button>
      ) : null}
    </nav>
  );
}
