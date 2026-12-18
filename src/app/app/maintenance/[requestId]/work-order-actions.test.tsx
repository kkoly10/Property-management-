import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkOrderActions } from "./work-order-actions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
// The evidence upload path calls the browser storage client; the completion-gating tests never invoke
// it, so a minimal stub keeps the module importable.
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ storage: { from: () => ({ uploadToSignedUrl: async () => ({ error: null }) }) } }) }));

const ORG = "10000000-0000-4000-8000-000000000001";
const WO = "20000000-0000-4000-8000-000000000002";
const DOC = "30000000-0000-4000-8000-000000000003";

// A fetch stub whose scan-status verdict and transition capture are set per test.
function stubFetch(scanStatus: string, onTransition?: (body: unknown) => void) {
  return vi.fn(async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.includes("/documents/upload-grants")) return json({ uploadUrl: "https://x.test/u?token=t", grantId: "g", storagePath: "p" });
    if (href.includes("/documents/finalize")) return json({ documentId: DOC });
    if (href.includes("/documents/scan-status")) return json({ versions: [{ documentId: DOC, uploadStatus: scanStatus }] });
    if (href.includes("/transitions")) { onTransition?.(JSON.parse(String(init?.body))); return json({ workOrderId: WO, status: "completed", version: 3 }); }
    return json({});
  });
}
const json = (body: unknown, ok = true) => ({ ok, json: async () => body } as Response);

async function uploadOneEvidence() {
  const input = screen.getByLabelText("Completion photo (required)") as HTMLInputElement;
  Object.defineProperty(input, "files", { value: [new File(["x"], "repair.jpg", { type: "image/jpeg" })], configurable: true });
  fireEvent.click(screen.getByRole("button", { name: /upload evidence/i }));
  await waitFor(() => expect(screen.getByText("repair.jpg")).toBeInTheDocument());
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

it("moves a draft into the existing lifecycle through an explicit in-house assignment", async () => {
  const fetch = vi.fn(async () => json({ workOrderId: WO, status: "accepted", version: 2 }));
  vi.stubGlobal("fetch", fetch);
  render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="draft" version={1} disabled={false} />);

  fireEvent.click(screen.getByRole("button", { name: "Assign in-house" }));
  await screen.findByText("Updated to accepted");
  expect(fetch).toHaveBeenCalledWith(`/api/v1/work-orders/${WO}/transitions`, expect.objectContaining({
    body: JSON.stringify({ expectedVersion: 1, transition: "assign_in_house" }),
  }));
});

it("labels device-local entry and does not send a reversed visit window", async () => {
  const fetch = vi.fn(async () => json({ workOrderId: WO, status: "scheduled", version: 3 }));
  vi.stubGlobal("fetch", fetch);
  render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="accepted" version={2} disabled={false} />);

  const fields = within(screen.getByRole("group", { name: "Visit window in this device’s time zone" }));
  fireEvent.change(fields.getByLabelText("Visit start"), { target: { value: "2026-07-15T12:00" } });
  fireEvent.change(fields.getByLabelText("Visit end"), { target: { value: "2026-07-15T11:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Schedule visit" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Choose a visit end after the start.");
  expect(fetch).not.toHaveBeenCalled();

  fireEvent.change(fields.getByLabelText("Visit end"), { target: { value: "2026-07-15T13:00" } });
  fireEvent.click(screen.getByRole("button", { name: "Schedule visit" }));
  await screen.findByText("Updated to scheduled");
  expect(fetch).toHaveBeenCalledWith(`/api/v1/work-orders/${WO}/transitions`, expect.objectContaining({
    body: JSON.stringify({ expectedVersion: 2, transition: "schedule", scheduledStart: new Date("2026-07-15T12:00").toISOString(),
      scheduledEnd: new Date("2026-07-15T13:00").toISOString() }),
  }));
});

describe("WorkOrderActions completion evidence gating", () => {
  it("blocks completion while evidence is still scanning", async () => {
    vi.stubGlobal("fetch", stubFetch("quarantined"));
    render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="in_progress" version={2} disabled={false} />);
    fireEvent.change(screen.getByLabelText("Completion notes (staff only)"), { target: { value: "Replaced the trap." } });
    await uploadOneEvidence();

    // Freshly uploaded evidence is scanning, so Mark complete must be disabled.
    const badge = within(screen.getByRole("listitem")).getByText("Scanning");
    expect(badge).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /mark complete/i })).toBeDisabled();
  });

  it("unblocks completion and sends only clean evidence once the scan clears", async () => {
    const transitions: unknown[] = [];
    vi.stubGlobal("fetch", stubFetch("clean", (body) => transitions.push(body)));
    render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="in_progress" version={2} disabled={false} />);
    fireEvent.change(screen.getByLabelText("Completion notes (staff only)"), { target: { value: "Replaced the trap." } });
    await uploadOneEvidence();

    fireEvent.click(screen.getByRole("button", { name: /refresh scan status/i }));
    await waitFor(() => expect(screen.getByText("Ready")).toBeInTheDocument());

    const complete = screen.getByRole("button", { name: /mark complete/i });
    await waitFor(() => expect(complete).toBeEnabled());
    fireEvent.click(complete);
    await waitFor(() => expect(transitions).toHaveLength(1));
    expect((transitions[0] as { evidenceDocumentIds: string[] }).evidenceDocumentIds).toEqual([DOC]);
  });

  it("demands replacement of rejected evidence and refuses to complete", async () => {
    vi.stubGlobal("fetch", stubFetch("rejected"));
    render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="in_progress" version={2} disabled={false} />);
    fireEvent.change(screen.getByLabelText("Completion notes (staff only)"), { target: { value: "Replaced the trap." } });
    await uploadOneEvidence();

    fireEvent.click(screen.getByRole("button", { name: /refresh scan status/i }));
    await waitFor(() => expect(screen.getByText("Rejected evidence must be replaced")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: /mark complete/i })).toBeDisabled();

    // Removing the rejected file clears the block.
    fireEvent.click(screen.getByRole("button", { name: /remove repair\.jpg/i }));
    await waitFor(() => expect(screen.queryByText("repair.jpg")).not.toBeInTheDocument());
    // Photos are required by default, so the job still waits for a clean replacement, and says so.
    expect(screen.getByRole("button", { name: /mark complete/i })).toBeDisabled();
    expect(screen.getByText("Upload a photo of the finished work to complete this job.")).toBeInTheDocument();
  });

  it("brings back evidence uploaded earlier on this device and re-checks its scan", async () => {
    vi.stubGlobal("fetch", stubFetch("quarantined"));
    render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="in_progress" version={2} disabled={false} />);
    await uploadOneEvidence();
    cleanup();

    // The operator leaves and comes back after the scanner cleared the file.
    const transitions: unknown[] = [];
    vi.stubGlobal("fetch", stubFetch("clean", (body) => transitions.push(body)));
    render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="in_progress" version={2} disabled={false} />);
    await waitFor(() => expect(screen.getByText("Ready")).toBeInTheDocument());
    expect(screen.getByText("repair.jpg")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Completion notes (staff only)"), { target: { value: "Replaced the trap." } });
    fireEvent.click(screen.getByRole("button", { name: /mark complete/i }));
    await waitFor(() => expect(transitions).toHaveLength(1));
    expect((transitions[0] as { evidenceDocumentIds: string[] }).evidenceDocumentIds).toEqual([DOC]);
    // Completed: nothing is left to bring back.
    await waitFor(() => expect(localStorage.length).toBe(0));
  });

  it("forgets remembered evidence once the work order has moved past in progress", () => {
    localStorage.setItem(`crecy:work-order-evidence:v1:${WO}`, JSON.stringify([{ documentId: DOC, filename: "repair.jpg", phase: "clean" }]));
    vi.stubGlobal("fetch", vi.fn());
    render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="awaiting_approval" version={4} disabled={false} />);
    expect(localStorage.length).toBe(0);
  });
});

describe("WorkOrderActions note for the resident", () => {
  it("saves the note before completing, and does not complete when the note is refused", async () => {
    const calls: string[] = [];
    let noteOk = false;
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL, init?: RequestInit) => {
      const href = String(url);
      calls.push(href.split("/").pop()!);
      if (href.endsWith("/resident-note")) {
        expect(JSON.parse(String(init?.body))).toEqual({ organizationId: ORG, note: "We replaced the valve." });
        expect((init?.headers as Record<string, string>)["idempotency-key"]).toBeTruthy();
        return noteOk ? json({ changed: true }) : json({ error: "You do not have maintenance access for this property." }, false);
      }
      if (href.endsWith("/transitions")) return json({ workOrderId: WO, status: "completed", version: 3 });
      return json({});
    }));
    render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="in_progress" version={2} disabled={false} evidenceRequired={false} />);
    fireEvent.change(screen.getByLabelText("Completion notes (staff only)"), { target: { value: "Vendor overbilled; dispute." } });
    fireEvent.change(screen.getByLabelText("Note for the resident (optional)"), { target: { value: "We replaced the valve." } });

    fireEvent.click(screen.getByRole("button", { name: /mark complete/i }));
    expect(await screen.findByText("You do not have maintenance access for this property.")).toBeInTheDocument();
    expect(calls).toEqual(["resident-note"]);

    noteOk = true;
    fireEvent.click(screen.getByRole("button", { name: /mark complete/i }));
    await screen.findByText("Updated to completed");
    expect(calls).toEqual(["resident-note", "resident-note", "transitions"]);
  });

  it("completes without a note call when the resident box is empty", async () => {
    const calls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string | URL) => {
      calls.push(String(url).split("/").pop()!);
      return json({ workOrderId: WO, status: "completed", version: 3 });
    }));
    render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="in_progress" version={2} disabled={false} evidenceRequired={false} />);
    fireEvent.change(screen.getByLabelText("Completion notes (staff only)"), { target: { value: "Replaced the trap." } });
    fireEvent.click(screen.getByRole("button", { name: /mark complete/i }));
    await screen.findByText("Updated to completed");
    expect(calls).toEqual(["transitions"]);
  });
});

it("offers a technician the steps of their own job and nothing a dispatcher decides", () => {
  vi.stubGlobal("fetch", vi.fn(async () => json({})));
  const { unmount } = render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="draft" version={1} disabled={false} technician />);
  expect(screen.getByRole("button", { name: "Take this job" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /cancel work order/i })).not.toBeInTheDocument();
  unmount();

  const progress = render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status="in_progress" version={4} disabled={false} technician />);
  expect(screen.getByLabelText("Completion notes (staff only)")).toBeInTheDocument();
  expect(screen.getByLabelText("Completion photo (required)")).toBeInTheDocument();
  expect(screen.queryByLabelText(/Actual cost/)).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /cancel work order/i })).not.toBeInTheDocument();
  progress.unmount();

  // A vendor's acceptance and closing the order are the dispatcher's, so there is nothing to show.
  for (const status of ["assigned", "completed"]) {
    const view = render(<WorkOrderActions workOrderId={WO} organizationId={ORG} status={status} version={2} disabled={false} technician />);
    expect(view.container).toBeEmptyDOMElement();
    view.unmount();
  }
});
