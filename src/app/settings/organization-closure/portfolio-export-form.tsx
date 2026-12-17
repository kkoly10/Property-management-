"use client";

import { useState, type FormEvent } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/ui/button";

export function PortfolioExportForm({ organizationId }: { organizationId: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const includeOriginals = new FormData(event.currentTarget).get("includeOriginals") === "on";
    setBusy(true);
    setMessage("");
    setFailed(false);
    try {
      const response = await fetch("/api/v1/portfolio-export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, includeOriginals }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null);
        setFailed(true);
        setMessage(typeof result?.error === "string" ? result.error : "The export could not be prepared.");
        return;
      }
      if (response.headers.get("Content-Type") !== "application/zip") throw new Error("Unexpected export format");
      const filename = /filename="(crecy-portfolio-[a-f0-9-]+\.zip)"/i.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = filename ?? "crecy-portfolio.zip";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setMessage("Your export is ready in browser downloads.");
    } catch {
      setFailed(true);
      setMessage("The export could not be downloaded. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form method="post" action="/api/v1/portfolio-export" onSubmit={download} className="space-y-3">
      <label className="flex min-h-10 items-center gap-3 text-sm">
        <input type="checkbox" name="includeOriginals" className="size-4 accent-primary" defaultChecked disabled={busy} />
        Include scanned document originals
      </label>
      <Button variant="outline" type="submit" disabled={busy}>
        <Download className="size-4" aria-hidden="true" />{busy ? "Preparing portfolio export…" : "Download portfolio export"}
      </Button>
      {message ? <p role={failed ? "alert" : "status"} className={`text-sm ${failed ? "text-destructive" : "text-muted-foreground"}`}>{message}</p> : null}
    </form>
  );
}
