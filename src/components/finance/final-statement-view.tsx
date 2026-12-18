import type { FinalStatement } from "@/lib/validation/move-out";

type StatementLocale = "en-US" | "es-MX";

const words = {
  "en-US": {
    title: "Final statement", version: (n: number) => `Version ${n}`, preview: "Preview, not issued",
    issued: "Issued", prepared: "Prepared", movedOut: "Moved out", unit: "Unit",
    forwarding: "Forwarding address", noForwarding: "No forwarding address on file.",
    deposit: "Security deposit", received: "Deposit received", refund: "Refunded", reference: "ref.",
    held: "Still held", noDeposit: "No deposit activity is recorded.",
    account: "Account", balanceDue: "Balance owed", credit: "Credit on account", settled: "Account balance",
    openCharges: "Unpaid charges", due: "due", note: "Note from your property team", other: "Other",
  },
  "es-MX": {
    title: "Estado de cuenta final", version: (n: number) => `Versión ${n}`, preview: "Vista previa, no emitida",
    issued: "Emitido", prepared: "Preparado", movedOut: "Fecha de salida", unit: "Unidad",
    forwarding: "Dirección para correspondencia", noForwarding: "No hay dirección para correspondencia registrada.",
    deposit: "Depósito de garantía", received: "Depósito recibido", refund: "Reembolsado", reference: "ref.",
    held: "Aún retenido", noDeposit: "No hay movimientos de depósito registrados.",
    account: "Cuenta", balanceDue: "Saldo pendiente", credit: "Saldo a tu favor", settled: "Saldo de la cuenta",
    openCharges: "Cargos sin cubrir", due: "vence", note: "Nota del equipo de tu propiedad", other: "Otro",
  },
} satisfies Record<StatementLocale, unknown>;

/**
 * The itemized move-out statement, exactly as stored. It renders a frozen snapshot, so staff and the
 * resident see the same lines the statement was issued with.
 */
export function FinalStatementView({ statement, locale = "en-US", issued }: {
  statement: FinalStatement; locale?: StatementLocale; issued: boolean;
}) {
  const t = words[locale];
  const money = (minor: number) => new Intl.NumberFormat(locale, { style: "currency", currency: statement.currencyCode }).format(minor / 100);
  const date = (value: string | null | undefined) => {
    if (!value) return "";
    const parsed = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
    return Number.isFinite(parsed.getTime())
      ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: value.length === 10 ? "UTC" : undefined }).format(parsed) : value;
  };
  const { deposit, account } = statement;
  const hasDeposit = deposit.receivedMinor > 0 || deposit.deductions.length > 0 || deposit.refunds.length > 0;
  const row = (label: string, value: string, strong = false) => <div className={`flex justify-between gap-4 py-1.5 ${strong ? "font-semibold" : ""}`}>
    <dt className="min-w-0 break-words">{label}</dt><dd data-financial-value className="shrink-0 tabular-nums">{value}</dd>
  </div>;

  return <article lang={locale} className="space-y-5 rounded-xl border bg-card p-5 text-sm print:border-0 print:p-0">
    <header className="space-y-1">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {issued && statement.version ? t.version(statement.version) : t.preview}
      </p>
      <h2 className="text-xl font-semibold">{t.title}</h2>
      <p className="font-medium">{statement.householdName}</p>
      <p className="text-muted-foreground">
        {statement.propertyName}{statement.unitCode ? ` · ${t.unit} ${statement.unitCode}` : ""}
        {statement.propertyAddress ? <><br />{statement.propertyAddress}</> : null}
      </p>
      <p className="text-muted-foreground">
        {statement.movedOutOn ? `${t.movedOut}: ${date(statement.movedOutOn)} · ` : ""}
        {issued && statement.issuedAt ? `${t.issued}: ${date(statement.issuedAt)}` : `${t.prepared}: ${date(statement.preparedOn)}`}
      </p>
    </header>

    <section className="space-y-1">
      <h3 className="font-semibold">{t.forwarding}</h3>
      {statement.forwardingAddress
        ? <p className="whitespace-pre-line break-words">{statement.forwardingAddress}</p>
        : <p className="text-muted-foreground">{t.noForwarding}</p>}
    </section>

    <section className="space-y-1">
      <h3 className="font-semibold">{t.deposit}</h3>
      {hasDeposit ? <dl className="divide-y">
        {row(t.received, money(deposit.receivedMinor))}
        {deposit.deductions.map((item, index) => <div key={`d${index}`}>
          {row(`${item.detail ?? t.other} (${date(item.effectiveOn)})`, `−${money(item.amountMinor)}`)}
        </div>)}
        {deposit.refunds.map((item, index) => <div key={`r${index}`}>
          {row(`${t.refund} ${date(item.effectiveOn)}${item.reference ? ` · ${t.reference} ${item.reference}` : ""}`, `−${money(item.amountMinor)}`)}
        </div>)}
        {row(t.held, money(deposit.heldMinor), true)}
      </dl> : <p className="text-muted-foreground">{t.noDeposit}</p>}
    </section>

    <section className="space-y-1">
      <h3 className="font-semibold">{t.account}</h3>
      <dl className="divide-y">
        {account.openCharges.map((charge, index) => <div key={`c${index}`}>
          {row(`${charge.description} (${t.due} ${date(charge.dueDate)})`, money(charge.remainingMinor))}
        </div>)}
        {row(account.balanceMinor > 0 ? t.balanceDue : account.balanceMinor < 0 ? t.credit : t.settled,
          money(Math.abs(account.balanceMinor)), true)}
      </dl>
    </section>

    {statement.note ? <section className="space-y-1">
      <h3 className="font-semibold">{t.note}</h3>
      <p className="whitespace-pre-line break-words">{statement.note}</p>
    </section> : null}
  </article>;
}
