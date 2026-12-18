"use client";

import { Printer } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Print / Save as PDF: how a signer keeps their own copy of the certificate (the e-sign disclosure's promise). */
export function PrintCertificateButton({ label }: { label: string }) {
  return <Button variant="outline" size="sm" onClick={() => window.print()}><Printer className="h-4 w-4" />{label}</Button>;
}
