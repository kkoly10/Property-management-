"use client";

import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Triggers the browser's print dialog (Save as PDF). Hidden in the printed output itself. */
export function PrintButton({ label }: { label: string }) {
  return (
    <Button variant="outline" size="sm" className="print:hidden" onClick={() => window.print()}>
      <Printer aria-hidden="true" className="h-4 w-4" />{label}
    </Button>
  );
}
