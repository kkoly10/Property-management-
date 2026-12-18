import { expect, it } from "vitest";
import { tenancyActions } from "./tenancy-actions";

const id = "62000000-0000-4000-8000-000000000001";
const base = `/app/tenancies/${id}`;

it.each([
  ["scheduled", [["Move-in", `${base}/move-in`]]],
  ["active", [["Move-in", `${base}/move-in`], ["Renew", `${base}/renewal`], ["Close out", `${base}/closeout`]]],
  ["notice_given", [["Renew", `${base}/renewal`], ["Close out", `${base}/closeout`]]],
  ["move_out_in_progress", [["Close out", `${base}/closeout`]]],
  ["closed", [["View closeout", `${base}/closeout`]]],
] as const)("offers the existing tenancy pages that fit a %s tenancy", (status, expected) => {
  expect(tenancyActions(id, status).map(({ label, href }) => [label, href])).toEqual(expected);
});

it("only offers the closeout record to someone who cannot manage leases", () => {
  expect(tenancyActions(id, "active", false)).toEqual([{ label: "View closeout", href: `${base}/closeout` }]);
});
