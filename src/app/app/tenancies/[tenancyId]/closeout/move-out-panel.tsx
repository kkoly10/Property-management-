"use client";

import Link from "next/link";
import { useState } from "react";
import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { formatDay } from "@/lib/tenancies/charge-money";
import {
  depositClockStartLabels, depositClockStarts, depositRuleReceiptSchema, finalStatementReceiptSchema,
  forwardingAddressReceiptSchema, type DepositClockStart, type TenancyMoveOut,
} from "@/lib/validation/move-out";
import { OutcomeAlert, useCommand } from "../tenancy-money-actions";

/** Plain words for where the deposit deadline stands. */
export function deadlineSummary(moveOut: TenancyMoveOut): string {
  if (moveOut.rule.returnDays === null) return `No deposit deadline is set for ${moveOut.propertyName}. Set one below so Crecy can track it.`;
  if (moveOut.closeoutState !== "returned") return `The ${moveOut.rule.returnDays}-day clock starts when the move-out is recorded.`;
  if (moveOut.deadline?.waitingForAddress) return `The ${moveOut.rule.returnDays}-day clock starts once the resident gives a forwarding address.`;
  if (!moveOut.deadline?.dueOn || moveOut.daysLeft === null) return "The deadline could not be worked out. Check the move-out date.";
  const due = formatDay(moveOut.deadline.dueOn);
  if (moveOut.statements.length) return `The final statement was issued. The deadline was ${due}.`;
  if (moveOut.daysLeft > 1) return `The deposit refund or itemized statement is due ${due}, in ${moveOut.daysLeft} days.`;
  if (moveOut.daysLeft === 1) return `The deposit refund or itemized statement is due tomorrow, ${due}.`;
  if (moveOut.daysLeft === 0) return `The deposit refund or itemized statement is due today, ${due}.`;
  return `The deposit refund or itemized statement was due ${due}, ${-moveOut.daysLeft} day${moveOut.daysLeft === -1 ? "" : "s"} ago.`;
}

function DepositRuleForm({ moveOut, organizationId }: { moveOut: TenancyMoveOut; organizationId: string }) {
  const [days, setDays] = useState(moveOut.rule.returnDays === null ? "" : String(moveOut.rule.returnDays));
  const [clockStart, setClockStart] = useState<DepositClockStart>(moveOut.rule.clockStart);
  const command = useCommand(depositRuleReceiptSchema);
  const parsedDays = days.trim() === "" ? null : Number(days);
  const valid = parsedDays === null || (Number.isInteger(parsedDays) && parsedDays >= 1 && parsedDays <= 90);
  const unchanged = parsedDays === moveOut.rule.returnDays && clockStart === moveOut.rule.clockStart;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!valid || unchanged) return;
    await command.run(`/api/v1/properties/${moveOut.propertyId}/deposit-rule`, { organizationId, returnDays: parsedDays, clockStart },
      (result) => result.returnDays === null ? "Deadline cleared for this property." : `Saved: ${result.returnDays} days for every move-out at ${moveOut.propertyName}.`);
  }

  return <form className="space-y-3" onSubmit={submit} aria-label="Deposit deadline rule">
    <div className="grid gap-3 sm:grid-cols-[120px_minmax(0,1fr)]">
      <div className="space-y-1.5">
        <Label htmlFor="deposit-days">Days allowed</Label>
        <Input id="deposit-days" inputMode="numeric" placeholder="30" value={days} disabled={command.pending}
          onChange={(event) => { setDays(event.target.value); command.reset(); }} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="deposit-clock">Clock starts</Label>
        <NativeSelect id="deposit-clock" value={clockStart} disabled={command.pending}
          onChange={(event) => { setClockStart(event.target.value as DepositClockStart); command.reset(); }}>
          {depositClockStarts.map((value) => <option key={value} value={value}>{depositClockStartLabels[value]}</option>)}
        </NativeSelect>
      </div>
    </div>
    <p className="text-xs text-muted-foreground">Most US states allow 14 to 60 days, and some start counting only once the tenant gives a forwarding address. Check your state&apos;s law. This applies to every home at {moveOut.propertyName}.</p>
    {!valid ? <p role="alert" className="text-xs text-destructive">Use a whole number from 1 to 90, or leave it empty.</p> : null}
    <Button type="submit" size="sm" variant="outline" disabled={command.pending || !valid || unchanged}>
      {command.pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
      Save deadline rule
    </Button>
    <OutcomeAlert outcome={command.outcome} />
  </form>;
}

function ForwardingAddressForm({ moveOut }: { moveOut: TenancyMoveOut }) {
  const [address, setAddress] = useState("");
  const command = useCommand(forwardingAddressReceiptSchema);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (address.trim().length < 10) return;
    const saved = await command.run(`/api/v1/tenancies/${moveOut.tenancyId}/forwarding-address`, { address },
      (result) => result.changed ? "Forwarding address saved." : "That address is already on file.");
    if (saved) setAddress("");
  }

  return <form className="space-y-2" onSubmit={submit} aria-label="Record a forwarding address">
    <Label htmlFor="forwarding-address">{moveOut.forwardingAddress ? "Replace the address" : "Record the address the resident gave you"}</Label>
    <Textarea id="forwarding-address" rows={3} maxLength={500} value={address} disabled={command.pending}
      placeholder={"12 Harbor Street, Apt 4\nSpringfield, IL 62701"} onChange={(event) => { setAddress(event.target.value); command.reset(); }} />
    <Button type="submit" size="sm" variant="outline" disabled={command.pending || address.trim().length < 10}>
      {command.pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
      Save address
    </Button>
    <OutcomeAlert outcome={command.outcome} />
  </form>;
}

function IssueStatementForm({ moveOut, organizationId }: { moveOut: TenancyMoveOut; organizationId: string }) {
  const [note, setNote] = useState("");
  const command = useCommand(finalStatementReceiptSchema);
  const reissue = moveOut.statements.length > 0;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const saved = await command.run(`/api/v1/tenancies/${moveOut.tenancyId}/final-statement`,
      { organizationId, note: note.trim() || null },
      (result) => `Statement version ${result.version} issued. Residents with portal access are emailed a link.`);
    if (saved) setNote("");
  }

  return <form className="space-y-2" onSubmit={submit} aria-label="Issue the final statement">
    <Label htmlFor="statement-note">Note to the resident (optional)</Label>
    <Textarea id="statement-note" rows={2} maxLength={1000} value={note} disabled={command.pending}
      placeholder="Refund mailed by check to the forwarding address." onChange={(event) => { setNote(event.target.value); command.reset(); }} />
    <p className="text-xs text-muted-foreground">
      {reissue ? "Issuing again sends a corrected version. Earlier versions stay on record." : "Record every deduction and refund in the deposit register first. The statement is frozen when issued."}
    </p>
    <Button type="submit" size="sm" disabled={command.pending}>
      {command.pending ? <LoaderCircle aria-hidden="true" className="h-4 w-4 animate-spin" /> : null}
      {reissue ? "Issue a corrected statement" : "Issue final statement"}
    </Button>
    <OutcomeAlert outcome={command.outcome} />
  </form>;
}

/** Deadline, forwarding address and final statement for one tenancy's move-out. */
export function MoveOutPanel({ moveOut, organizationId }: { moveOut: TenancyMoveOut; organizationId: string }) {
  const latest = moveOut.statements[0];
  const late = moveOut.statements.length === 0 && moveOut.daysLeft !== null && moveOut.daysLeft < 0;
  return <Card id="move-out-statement">
    <CardHeader>
      <CardTitle>Deposit deadline and final statement</CardTitle>
      <CardDescription className={late ? "font-medium text-destructive" : undefined}>{deadlineSummary(moveOut)}</CardDescription>
    </CardHeader>
    <CardContent className="space-y-6">
      {moveOut.canEditRule ? <DepositRuleForm moveOut={moveOut} organizationId={organizationId} /> : null}

      <section className="space-y-2">
        <h3 className="text-base font-semibold">Forwarding address</h3>
        {moveOut.forwardingAddress ? <div className="space-y-1 text-sm">
          <p className="whitespace-pre-line break-words">{moveOut.forwardingAddress.address}</p>
          <p className="text-xs text-muted-foreground">
            Given by {moveOut.forwardingAddress.providedByKind === "resident" ? "the resident" : "staff"} on {formatDay(moveOut.forwardingAddress.providedAt.slice(0, 10))}.
          </p>
        </div> : <p className="text-sm text-muted-foreground">None yet. Residents can add one from their portal.</p>}
        {moveOut.canRecordAddress ? <ForwardingAddressForm moveOut={moveOut} /> : null}
      </section>

      <section className="space-y-2">
        <h3 className="text-base font-semibold">Final statement</h3>
        {latest ? <p className="text-sm">Version {latest.version} issued {formatDay(latest.issuedAt.slice(0, 10))}.</p> : null}
        {latest || moveOut.preview ? <Button asChild size="sm" variant="outline">
          <Link href={`/app/tenancies/${moveOut.tenancyId}/final-statement`}>{latest ? "View or print the statement" : "Preview the statement"}</Link>
        </Button> : null}
        {moveOut.canIssue ? <IssueStatementForm moveOut={moveOut} organizationId={organizationId} />
          : moveOut.closeoutState !== "returned" ? <p className="text-sm text-muted-foreground">Record the move-out to prepare the statement.</p> : null}
      </section>
    </CardContent>
  </Card>;
}
