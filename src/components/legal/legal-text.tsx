import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Display a legal document body inside a signing screen.
 *
 * Bodies are authored in a small markdown subset (`#` and `##` headings, `- ` lists, `**bold**`) and
 * hard-wrapped at about 105 characters. Printing them raw showed the markers and broke sentences at
 * the source line ends, which is what a signer saw right before consenting.
 *
 * This builds React elements, so no part of a body can become markup. It only changes the display: the
 * consent version and hash still cover the unmodified source text.
 */
function inline(text: string, key: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, index) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4
      ? <strong key={`${key}-${index}`} className="font-semibold text-foreground">{part.slice(2, -2)}</strong>
      : part);
}

const unwrap = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();

export function LegalText({ body, className }: { body: string; className?: string }) {
  const blocks = body.split(/\n\s*\n/).map((block) => block.trim()).filter(Boolean);
  return <div className={cn("space-y-3 text-sm leading-6", className)}>
    {blocks.map((block, index) => {
      const key = `legal-${index}`;
      if (block.startsWith("# ")) return <p key={key} className="text-base font-semibold text-foreground">{inline(unwrap(block.slice(2)), key)}</p>;
      if (block.startsWith("## ")) return <p key={key} className="pt-1 font-semibold text-foreground">{inline(unwrap(block.slice(3)), key)}</p>;
      if (block.startsWith("- ")) {
        return <ul key={key} className="list-disc space-y-1 pl-5">
          {block.split(/\n(?=- )/).map((item, itemIndex) => <li key={`${key}-${itemIndex}`}>{inline(unwrap(item.replace(/^-\s*/, "")), `${key}-${itemIndex}`)}</li>)}
        </ul>;
      }
      return <p key={key}>{inline(unwrap(block), key)}</p>;
    })}
  </div>;
}
