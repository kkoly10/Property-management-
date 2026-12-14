import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { seedOperatorOwnerApprovalBacklog, seedReplacedOperatorApprovalWorkOrder } from "../scripts/operator-owner-approval-postgres-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const path = "/app/owner-approvals";

test("scoped operators page all pending approvals and open the exact retired work order", async ({ browser, baseURL }) => {
  expect(baseURL).toBe("http://127.0.0.1:3247");
  const fixture = await prepareLocalMaintenance();
  const { admin, predecessor, successor, password, org, primaryProperty, separateProperty, owners, episode, read, command } = fixture;
  const unit = quote(read<string>(`select to_json(unit_id) from public.tenancies where id=${quote(episode.tenancyId)};`));
  const { retired, replacement } = seedReplacedOperatorApprovalWorkOrder(fixture);
  seedOperatorOwnerApprovalBacklog({ ...fixture, unit }, 150, 110, "BROWSER-APPROVAL-MAIN-");
  const outsideProperty = quote(separateProperty);
  const outsideUnit = command(admin, `create_unit(${org},${outsideProperty},null,'B','Apartment',2,1,700,${quote(fixture.nonce + "-outside-unit")})`).unitId;
  const effectiveFrom = read<string>("select to_json(current_date-30);");
  command(admin, `create_ownership_interest(${org},${outsideProperty},${quote(owners[1].ownerEntityId)},
    1,${quote(effectiveFrom)},null,${quote(fixture.nonce + "-outside-ownership")})`);
  seedOperatorOwnerApprovalBacklog({ ...fixture, property: outsideProperty, unit: quote(outsideUnit) }, 3, 3, "BROWSER-APPROVAL-OUTSIDE-");
  fixture.sql(`update public.owner_approval_requests set requested_at='2025-06-01T12:00:00Z' where organization_id=${org};`);

  const expectedIds = read<string[]>(`select jsonb_agg(id order by requested_at desc,id desc)
    from public.owner_approval_requests where organization_id=${org} and property_id=${quote(primaryProperty)} and status='pending';`);
  const archived = read<{ approvalId: string; reference: string; scope: string; replacementReference: string }>(`select jsonb_build_object(
    'approvalId',r.id,'reference',w.public_reference,'scope',w.scope,'replacementReference',replacement.public_reference)
    from public.owner_approval_requests r join public.work_orders w on w.id=r.work_order_id
    join public.work_orders replacement on replacement.id=${quote(replacement.workOrderId)}
    where r.organization_id=${org} and r.work_order_id=${quote(retired.workOrderId)}
      and r.owner_entity_id=${quote(owners[0].ownerEntityId)};`);
  const footprint = () => read(`select jsonb_build_object('count',count(*),'versionTotal',sum(version))
    from public.owner_approval_requests where organization_id=${org};`);
  const baseline = footprint();
  expect(expectedIds).toHaveLength(220);
  expect(read<number>(`select to_json(count(*)) from auth.mfa_factors where user_id in (${quote(predecessor.id)},${quote(successor.id)});`)).toBe(0);

  const contexts = await Promise.all([
    browser.newContext({ baseURL, viewport: { width: 390, height: 844 } }),
    browser.newContext({ baseURL, viewport: { width: 880, height: 920 } }),
  ]);
  try {
    const [operator, outside] = await Promise.all(contexts.map((context) => context.newPage()));
    // Both sessions use verified synthetic accounts and password Auth at AAL1.
    await signIn(operator, predecessor.email, password, path);
    await expect(operator.getByRole("heading", { name: "Owner approvals", exact: true })).toBeVisible();
    const open = operator.getByRole("list", { name: "Open approvals" });
    const scanned: string[] = [];
    while (scanned.length < expectedIds.length) {
      await expect(operator.getByRole("link", { name: "Open (220)", exact: true })).toHaveAttribute("aria-current", "page");
      await expect(open.getByRole("link").first()).toHaveAttribute("href", `${path}/${expectedIds[scanned.length]}`);
      const ids = await open.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")!.split("/").at(-1)!));
      expect(ids.length).toBeGreaterThan(0);
      expect(ids.length).toBeLessThanOrEqual(25);
      scanned.push(...ids);
      if (scanned.length < expectedIds.length) {
        const next = operator.getByRole("link", { name: "Next page", exact: true });
        const destination = await next.getAttribute("href");
        expect(destination).toContain("after=open.");
        await Promise.all([operator.waitForURL((url) => url.pathname + url.search === destination), next.click()]);
      }
    }
    expect(scanned).toEqual(expectedIds);
    await expect(operator.getByRole("link", { name: "Next page", exact: true })).toHaveCount(0);

    await operator.getByRole("link", { name: "History (2)", exact: true }).click();
    const history = operator.getByRole("list", { name: "Approval history" });
    await expect(history.getByRole("link")).toHaveCount(2);
    await history.locator(`a[href="${path}/${archived.approvalId}"]`).click();
    await expect(operator.getByRole("heading", { name: `Approval for ${archived.reference}` })).toBeVisible();
    await expect(operator.getByText(archived.scope, { exact: true })).toBeVisible();
    await expect(operator.getByText(archived.replacementReference, { exact: false })).toHaveCount(0);
    await expect(operator.getByRole("link", { name: "Open historical work order" }))
      .toHaveAttribute("href", `/app/maintenance/${retired.requestId}/work-orders/${retired.workOrderId}`);
    await expect.poll(() => operator.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    await signIn(outside, successor.email, password, path);
    await expect(outside.getByRole("link", { name: "Open (3)", exact: true })).toBeVisible();
    await expect(outside.getByRole("list", { name: "Open approvals" }).getByRole("link")).toHaveCount(3);
    await outside.goto(`${path}/${archived.approvalId}`);
    await expect(outside.getByRole("heading", { name: "404" })).toBeVisible();
    await expect(outside.getByText(archived.scope, { exact: true })).toHaveCount(0);
    expect(footprint()).toEqual(baseline);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
