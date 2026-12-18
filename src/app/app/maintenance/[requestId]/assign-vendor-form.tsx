"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, LoaderCircle, Plus, UserPlus, Wrench, X } from "lucide-react";
import { z } from "zod";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { WorkspacePanel } from "@/components/crecy/workspace-panel";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { maintenanceCreationRejectedHeader, maintenanceExpectedActorHeader } from "@/lib/api/maintenance-create-contract";
import type { Vendor } from "@/lib/data/maintenance";

const workOrderReceipt = z.object({ workOrderId: z.uuid(), publicReference: z.string().regex(/^WO-[A-F0-9]{12}$/),
  status: z.enum(["assigned", "draft"]), ownerApprovalStatus: z.literal("pending").nullable() });
const vendorReceipt = z.object({ vendorId: z.uuid(), displayName: z.string().min(1), status: z.literal("active") });
const rejection = z.object({ error: z.string().min(1) });
type Result = z.infer<typeof workOrderReceipt>;
type Creation = { key: string; body: string; actorId: string; organizationId: string; maintenanceRequestId: string };
type WorkOrderCreation = Creation & { status: Result["status"] };
type VendorCreation = Creation & { displayName: string };
type Unconfirmed<T extends Creation> = { creation: T; message?: string };
const toMinor = (value: string) => { if (!value.trim()) return null; const number = Number(value); return Number.isFinite(number) && Number.isSafeInteger(Math.round(number * 100)) ? Math.round(number * 100) : null; };

async function requestCreation<T>(endpoint: string, creation: Creation, receipt: z.ZodType<T>) {
  try {
    const response = await fetch(endpoint, {
      method: "POST", headers: { "content-type": "application/json", "idempotency-key": creation.key,
        [maintenanceExpectedActorHeader]: creation.actorId }, body: creation.body,
    });
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 201) {
      const parsed = receipt.safeParse(body);
      if (parsed.success) return { kind: "confirmed", receipt: parsed.data } as const;
    } else if (response.status >= 400 && response.status < 500 && response.headers.get(maintenanceCreationRejectedHeader) === "true") {
      const parsed = rejection.safeParse(body);
      if (parsed.success) return { kind: "rejected", message: parsed.data.error } as const;
    }
  } catch {
    // A network or response error can occur after the database commits.
  }
  return { kind: "unconfirmed" } as const;
}

/**
 * Triage work for the in-house team or for a vendor that can be added without leaving the form.
 *
 * The zero-vendor state used to be a sentence telling the operator to go and do something else. For a
 * brand-new organization that is every first work order, and the scope, priority and cost they had
 * already typed were the price of following that instruction.
 *
 * Three things make the inline path safe, and each is load-bearing:
 *
 *   * The vendor fields are NOT a nested `<form>` — that is invalid markup, and the browser resolves
 *     it by discarding the inner one. They are a div whose button is `type="button"`.
 *   * Enter inside a vendor field is intercepted. Left alone it submits the enclosing work-order
 *     form, which is the opposite of what someone typing a vendor name intends.
 *   * Creation does not call `router.refresh()`. Refreshing re-renders the server component and takes
 *     the half-filled work order with it; the new vendor is appended to local state instead, which is
 *     the whole point of doing this here rather than on the directory page.
 */
/**
 * `inHouseOnly` is the technician's form: the scope of the work and nothing else. Choosing a vendor,
 * an estimate, an owner approval or the official priority is the dispatcher's call, and the command
 * refuses each of them from a technician, so the form does not send them.
 */
export function AssignVendorForm({ maintenanceRequestId, organizationId, actorId, vendors, disabled, inHouseOnly = false, canAddVendor = true }: {
  maintenanceRequestId: string; organizationId: string; actorId: string | null; vendors: Vendor[]; disabled: boolean;
  inHouseOnly?: boolean;
  /** False for a coordinator limited to some properties: they assign vendors but cannot add one. */
  canAddVendor?: boolean;
}) {
  const router = useRouter();
  const [options, setOptions] = useState<Vendor[]>(vendors);
  const [vendorId, setVendorId] = useState(inHouseOnly ? "" : vendors[0]?.vendorId ?? "");
  const [scope, setScope] = useState("");
  const [priority, setPriority] = useState("medium");
  const [estimatedCost, setEstimatedCost] = useState("");
  const [currencyCode, setCurrencyCode] = useState("USD");
  const [ownerApprovalRequired, setOwnerApprovalRequired] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [unconfirmedWorkOrder, setUnconfirmedWorkOrder] = useState<Unconfirmed<WorkOrderCreation> | null>(null);
  const inFlight = useRef(false);

  // Keep inline vendor setup visible when the directory is empty.
  const [addingVendor, setAddingVendor] = useState(!inHouseOnly && canAddVendor && vendors.length === 0);
  const [vendorName, setVendorName] = useState("");
  const [vendorEmail, setVendorEmail] = useState("");
  const [vendorPhone, setVendorPhone] = useState("");
  const [vendorPending, setVendorPending] = useState(false);
  const [vendorError, setVendorError] = useState<string | null>(null);
  const [unconfirmedVendor, setUnconfirmedVendor] = useState<Unconfirmed<VendorCreation> | null>(null);
  const vendorSelect = useRef<HTMLSelectElement>(null);
  const vendorNameField = useRef<HTMLInputElement>(null);

  function sameContext(creation: Creation) {
    return creation.actorId === actorId && creation.organizationId === organizationId
      && creation.maintenanceRequestId === maintenanceRequestId;
  }

  async function sendVendor(creation: VendorCreation, retry: boolean) {
    if (disabled || !actorId || inFlight.current || unconfirmedWorkOrder) return;
    if (!sameContext(creation)) {
      setUnconfirmedVendor({ creation, message: "Reopen the original maintenance request in the same workspace and account." });
      return;
    }
    inFlight.current = true;
    setVendorPending(true); setVendorError(null);
    try {
      const response = await requestCreation("/api/v1/vendors", creation, vendorReceipt);
      if (response.kind === "rejected" && !retry) {
        setVendorError(response.message);
        return;
      }
      if (response.kind !== "confirmed" || response.receipt.displayName !== creation.displayName) {
        setUnconfirmedVendor({ creation, message: response.kind === "rejected" ? response.message : undefined });
        return;
      }
      const created: Vendor = { ...response.receipt, email: null, phoneE164: null };
      setOptions((current) => [...current.filter((option) => option.vendorId !== created.vendorId), created]
        .sort((a, b) => a.displayName.localeCompare(b.displayName)));
      setVendorId(created.vendorId);
      setVendorName(""); setVendorEmail(""); setVendorPhone("");
      setUnconfirmedVendor(null);
      setAddingVendor(false);
      // Land on the field that now holds the answer, rather than wherever the collapsed panel was.
      requestAnimationFrame(() => vendorSelect.current?.focus());
    } finally {
      inFlight.current = false;
      setVendorPending(false);
    }
  }

  async function createVendor() {
    if (!actorId || !vendorName.trim()) return;
    if (unconfirmedVendor) return sendVendor(unconfirmedVendor.creation, true);
    const displayName = vendorName.trim();
    return sendVendor({ key: crypto.randomUUID(), actorId, organizationId, maintenanceRequestId, displayName,
      body: JSON.stringify({ organizationId, displayName, ...(vendorEmail.trim() ? { email: vendorEmail.trim() } : {}),
        ...(vendorPhone.trim() ? { phoneE164: vendorPhone.trim() } : {}) }),
    }, false);
  }

  async function sendWorkOrder(creation: WorkOrderCreation, retry: boolean) {
    if (disabled || !actorId || inFlight.current || unconfirmedVendor) return;
    if (!sameContext(creation)) {
      setUnconfirmedWorkOrder({ creation, message: "Reopen the original maintenance request in the same workspace and account." });
      return;
    }
    inFlight.current = true;
    setPending(true); setError(null);
    try {
      const response = await requestCreation("/api/v1/work-orders", creation, workOrderReceipt);
      if (response.kind === "rejected" && !retry) {
        setError(response.message);
        return;
      }
      if (response.kind !== "confirmed" || response.receipt.status !== creation.status) {
        setUnconfirmedWorkOrder({ creation, message: response.kind === "rejected" ? response.message : undefined });
        return;
      }
      setResult(response.receipt);
      setUnconfirmedWorkOrder(null);
      router.refresh();
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!actorId || unconfirmedVendor) return;
    if (unconfirmedWorkOrder) return sendWorkOrder(unconfirmedWorkOrder.creation, true);
    if (inHouseOnly) {
      return sendWorkOrder({ key: crypto.randomUUID(), actorId, organizationId, maintenanceRequestId, status: "draft",
        body: JSON.stringify({ organizationId, maintenanceRequestId, scope }) }, false);
    }
    const estimatedCostMinor = toMinor(estimatedCost);
    if (estimatedCost.trim() && estimatedCostMinor === null) { setError("Enter a valid estimated cost."); return; }
    return sendWorkOrder({ key: crypto.randomUUID(), actorId, organizationId, maintenanceRequestId,
      status: vendorId ? "assigned" : "draft", body: JSON.stringify({
        organizationId, maintenanceRequestId, vendorId: vendorId || undefined, scope,
        estimatedCostMinor: estimatedCostMinor ?? undefined, currencyCode: estimatedCostMinor !== null ? currencyCode : undefined,
        ownerApprovalRequired, officialPriority: priority,
      }),
    }, false);
  }

  if (result) return <Alert className="border-[#abefc6] bg-[#ecfdf3] text-success"><CheckCircle2 className="h-5 w-5" /><AlertTitle>Work order {result.publicReference} created</AlertTitle><AlertDescription>{result.status === "draft" ? "Assign the draft in-house to schedule the work." : `Status: ${result.status.replaceAll("_", " ")}.`}{result.ownerApprovalStatus ? " Completion requires owner approval." : ""}</AlertDescription></Alert>;

  const busy = disabled || !actorId || pending || Boolean(unconfirmedWorkOrder);
  const vendorFieldsLocked = busy || vendorPending || Boolean(unconfirmedVendor);

  return <form onSubmit={submit} className="space-y-5">
    <WorkspacePanel
      title={inHouseOnly ? "Start the work order" : "Triage and assign"}
      description={inHouseOnly ? "Say what you will do. You book the visit next." : "Set the official priority and choose who will handle the work."}
      bodyClassName="space-y-4 p-5 sm:p-6"
    >
      {inHouseOnly ? null : <>
      <div className="space-y-2"><Label htmlFor="wo-priority">Official priority</Label><NativeSelect id="wo-priority" value={priority} disabled={busy} onChange={(event) => setPriority(event.target.value)}><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="emergency">Emergency</option></NativeSelect></div>

      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Label htmlFor="wo-vendor">Vendor or in-house team</Label>
          {!addingVendor && canAddVendor ? (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => { setAddingVendor(true); requestAnimationFrame(() => vendorNameField.current?.focus()); }}>
              <Plus aria-hidden="true" className="h-4 w-4" />Add vendor
            </Button>
          ) : null}
        </div>
        <NativeSelect ref={vendorSelect} id="wo-vendor" value={vendorId} disabled={busy || vendorPending} onChange={(event) => setVendorId(event.target.value)}>
          <option value="">In-house team</option>
          {options.map((vendor) => <option key={vendor.vendorId} value={vendor.vendorId}>{vendor.displayName}</option>)}
        </NativeSelect>
        {!canAddVendor && options.length === 0
          ? <p className="text-xs text-muted-foreground">No vendors in this workspace yet. Someone who manages every property can add one; until then, keep it in-house.</p>
          : null}

        {addingVendor ? (
          /* Not a <form>: this sits inside the work-order form, and nesting forms is invalid markup. */
          <div
            className="space-y-3 rounded-lg border bg-muted/20 p-4"
            onKeyDown={(event) => {
              // Enter here means "add this vendor", never "create the work order".
              if (event.key === "Enter") { event.preventDefault(); void createVendor(); }
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">New vendor</p>
              {options.length ? <Button type="button" variant="ghost" size="sm" disabled={vendorFieldsLocked} onClick={() => { setAddingVendor(false); setVendorError(null); }}><X aria-hidden="true" className="h-4 w-4" />Cancel</Button> : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="wo-vendor-name">Name</Label>
              <Input ref={vendorNameField} id="wo-vendor-name" value={vendorName} maxLength={160} placeholder="Northside Plumbing" disabled={vendorFieldsLocked} onChange={(event) => setVendorName(event.target.value)} />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="wo-vendor-email">Email <span className="text-muted-foreground">(optional)</span></Label>
                <Input id="wo-vendor-email" type="email" value={vendorEmail} placeholder="dispatch@example.com" disabled={vendorFieldsLocked} onChange={(event) => setVendorEmail(event.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="wo-vendor-phone">Phone <span className="text-muted-foreground">(optional)</span></Label>
                <Input id="wo-vendor-phone" aria-describedby="wo-vendor-phone-format" value={vendorPhone} placeholder="+14045551234" disabled={vendorFieldsLocked} onChange={(event) => setVendorPhone(event.target.value)} />
                <p id="wo-vendor-phone-format" className="text-xs text-muted-foreground">E.164 format, e.g. +14045551234.</p>
              </div>
            </div>
            {vendorError ? <Alert variant="destructive"><AlertTitle>Vendor not added</AlertTitle><AlertDescription>{vendorError}</AlertDescription></Alert> : null}
            {unconfirmedVendor ? <Alert variant="info">
              <AlertTitle>Vendor creation unconfirmed</AlertTitle>
              <AlertDescription>{unconfirmedVendor.message ?? "The vendor may already be in the directory. Retry to confirm the original submission."}</AlertDescription>
            </Alert> : null}
            <Button type="button" variant="secondary" disabled={busy || vendorPending || !vendorName.trim()} onClick={() => void createVendor()}>
              {vendorPending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : <UserPlus aria-hidden="true" className="h-4 w-4" />}
              {vendorPending ? unconfirmedVendor ? "Checking confirmation…" : "Adding…" : unconfirmedVendor ? "Retry vendor confirmation" : "Add vendor"}
            </Button>
          </div>
        ) : null}
      </div>

      </>}
      <div className="space-y-2"><Label htmlFor="wo-scope">Scope of work</Label><Textarea id="wo-scope" required minLength={3} maxLength={2000} placeholder="Diagnose and repair the kitchen sink leak." value={scope} disabled={busy} onChange={(event) => setScope(event.target.value)} /></div>
      {inHouseOnly ? null : <>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2"><Label htmlFor="wo-cost">Estimated cost (optional)</Label><Input id="wo-cost" inputMode="decimal" placeholder="0.00" value={estimatedCost} disabled={busy} onChange={(event) => setEstimatedCost(event.target.value)} /></div>
        <div className="space-y-2"><Label htmlFor="wo-currency">Currency</Label><NativeSelect id="wo-currency" value={currencyCode} disabled={busy || !estimatedCost.trim()} onChange={(event) => setCurrencyCode(event.target.value)}><option value="USD">USD</option><option value="CAD">CAD</option><option value="MXN">MXN</option></NativeSelect></div>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ownerApprovalRequired} disabled={busy} onChange={(event) => setOwnerApprovalRequired(event.target.checked)} />Require owner approval before this can be marked complete</label>
      </>}
      {error ? <Alert variant="destructive"><AlertTitle>Work order not created</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      {unconfirmedWorkOrder ? <Alert variant="info">
        <AlertTitle>Work order creation unconfirmed</AlertTitle>
        <AlertDescription>{unconfirmedWorkOrder.message ?? "The work order may already be recorded. Retry to confirm the original submission."}</AlertDescription>
      </Alert> : null}
      {!disabled && !actorId ? <p role="alert" className="text-sm text-muted-foreground">The signed-in account could not be verified. Reopen this maintenance request to continue.</p> : null}
      <Button className="w-full" size="lg" disabled={disabled || !actorId || pending || vendorPending || Boolean(unconfirmedVendor) || !scope.trim()}>
        {pending ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Wrench className="h-4 w-4" />}
        {pending ? unconfirmedWorkOrder ? "Checking confirmation…" : "Creating…" : unconfirmedWorkOrder ? "Retry work order confirmation" : "Create work order"}
      </Button>
    </WorkspacePanel>
  </form>;
}
