import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { seedOwnerPortalStatementHistory } from "../scripts/owner-portal-statement-history-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const history = "/owner/statements";
const statementLink = (id: string) => `${history}/${id}`;
const csvLink = (id: string) => `/api/v1/owner-statements/${id}/export`;
const historyRows = (page: Page) => page.getByRole("list", { name: "Finalized owner statements" });
const listed = (page: Page) => historyRows(page).getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")));

test("an owner finds exact older finalized versions and CSV through scoped statement history", async ({ page, browser, baseURL }, testInfo) => {
  const fixture = await prepareLocalMaintenance();
  const { owner, sibling, original, corrected, siblingStatement, statements, accountingState } = seedOwnerPortalStatementHistory(fixture);
  const before = accountingState();
  const earlierLink = statementLink(original.statementSnapshotId);

  await signIn(page, owner.who.email, fixture.password, "/owner");
  await expect(page.locator(`a[href="${earlierLink}"]`)).toHaveCount(0);
  await page.getByRole("link", { name: "View statement history", exact: true }).click();
  await expect(page).toHaveURL(history);
  await expect(page.getByRole("heading", { name: "Statement history", exact: true })).toBeVisible();
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(20);
  expect(await listed(page)).toEqual(statements.slice(0, 20).map(({ id }: { id: string }) => statementLink(id)));
  await page.getByRole("link", { name: "Next page", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("after") === `owner-statements.${statements[19].id}`);
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(3);
  expect(await listed(page)).toEqual(statements.slice(20).map(({ id }: { id: string }) => statementLink(id)));
  await expect(historyRows(page).locator(`a[href="${statementLink(statements[20].id)}"]`).getByText("$0.00", { exact: true })).toBeVisible();
  await expect(historyRows(page).locator(`a[href="${statementLink(corrected.statementSnapshotId)}"]`).getByText("Version 2", { exact: false })).toBeVisible();
  await historyRows(page).locator(`a[href="${earlierLink}"]`).click();
  await expect(page).toHaveURL(earlierLink);
  await expect(page.getByRole("heading", { name: "Handoff fixture primary owner statement", exact: true })).toBeVisible();
  await expect(page.getByText(original.sha256Hex, { exact: true })).toBeVisible();
  const download = page.getByRole("link", { name: "Download CSV", exact: true });
  await expect(download).toHaveAttribute("href", csvLink(original.statementSnapshotId));
  const csv = await page.request.get(csvLink(original.statementSnapshotId));
  expect(csv.status()).toBe(200);
  const contents = await csv.text();
  expect(contents).toContain(`Integrity SHA-256,${original.sha256Hex}`);
  expect(contents).toContain("Net owner position,550.00");

  await page.goBack();
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(3);
  await page.getByRole("link", { name: "First page", exact: true }).click();
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(20);
  await page.goto(`${history}?after=owner-statements.${siblingStatement.statementSnapshotId}`);
  await expect(page.getByText("Statement page unavailable", { exact: true })).toBeVisible();
  await expect(historyRows(page)).toHaveCount(0);
  await page.getByRole("link", { name: "Start from the first page", exact: true }).click();
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(20);

  fixture.sql(`update public.organization_subscriptions set status='restricted' where organization_id=${fixture.org} and plan_code='pro';`);
  await page.reload();
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(20);
  expect((await page.request.get(csvLink(original.statementSnapshotId))).status()).toBe(200);
  await page.goto(earlierLink);
  await expect(page.getByText("Superseded · v1", { exact: true })).toBeVisible();
  const latest = page.getByRole("link", { name: "View latest version (v2)" });
  await expect(latest).toHaveAttribute("href", statementLink(corrected.statementSnapshotId));
  await latest.click();
  await expect(page).toHaveURL(statementLink(corrected.statementSnapshotId));
  await expect(page.getByText(corrected.sha256Hex, { exact: true })).toBeVisible();
  const previous = page.getByRole("link", { name: "View previous version (v1)" });
  await expect(previous).toHaveAttribute("href", earlierLink);
  await previous.click();
  await expect(page).toHaveURL(earlierLink);
  await expect(page.getByText(original.sha256Hex, { exact: true })).toBeVisible();
  expect(await (await page.request.get(csvLink(original.statementSnapshotId))).text()).toBe(contents);
  const otherOwner = await browser.newContext({ baseURL });
  try {
    const otherPage = await otherOwner.newPage();
    await signIn(otherPage, sibling.who.email, fixture.password, history);
    expect(await listed(otherPage)).toEqual([statementLink(siblingStatement.statementSnapshotId)]);
    expect((await otherPage.request.get(earlierLink)).status()).toBe(404);
    expect((await otherPage.request.get(statementLink(corrected.statementSnapshotId))).status()).toBe(404);
    expect((await otherPage.request.get(csvLink(original.statementSnapshotId))).status()).toBe(404);
  } finally {
    await otherOwner.close();
  }
  expect(accountingState()).toBe(before);
  const output = testInfo.outputPath("owner-statement-history-evidence.json");
  await writeFile(output, JSON.stringify({ ownerSnapshots: statements.length, pageSizes: [20, 3],
    tiedPageBoundary: true, originalCsvMatched: true, zeroValueShown: true, unauthorizedCursorDenied: true,
    siblingReadDenied: true, restrictedPlanContinuity: true, accountingUnchanged: true,
    exactVersionNavigation: true, originalCsvBytesRetained: true }, null, 2) + "\n");
  await testInfo.attach("owner statement history readback", { path: output, contentType: "application/json" });
});
