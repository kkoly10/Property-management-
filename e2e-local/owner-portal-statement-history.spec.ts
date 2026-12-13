import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { seedOwnerPortalStatementHistory } from "../scripts/owner-portal-statement-history-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const history = "/owner/statements";
const statementLink = (id: string) => `${history}/${id}`;
const spanishHistory = `${history}?lang=es-MX`;
const spanishStatementLink = (id: string) => `${statementLink(id)}?lang=es-MX`;
const csvLink = (id: string) => `/api/v1/owner-statements/${id}/export`;
const historyRows = (page: Page) => page.getByRole("list", { name: "Estados de cuenta finalizados del propietario" });
const listed = (rows: ReturnType<typeof historyRows>) => rows.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")));
const mexicanDollars = new Intl.NumberFormat("es-MX", { style: "currency", currency: "USD" });

test("an owner finds exact older finalized versions and CSV through scoped statement history", async ({ page, browser, baseURL }, testInfo) => {
  const fixture = await prepareLocalMaintenance();
  const { owner, sibling, original, corrected, siblingStatement, statements, accountingState } = seedOwnerPortalStatementHistory(fixture);
  const before = accountingState();
  const earlierLink = spanishStatementLink(original.statementSnapshotId);

  await signIn(page, owner.who.email, fixture.password, "/owner");
  const englishCsv = await page.request.get(csvLink(original.statementSnapshotId));
  expect(englishCsv.status()).toBe(200);
  const originalCsvBytes = await englishCsv.body();
  await page.goto("/owner?lang=es-MX");
  await expect(page.locator(`a[href="${earlierLink}"]`)).toHaveCount(0);
  await page.getByRole("link", { name: "Ver historial de estados de cuenta", exact: true }).click();
  await expect(page).toHaveURL(spanishHistory);
  await expect(page.locator('[lang="es-MX"]').getByRole("heading", { name: "Historial de estados de cuenta", exact: true })).toBeVisible();
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(20);
  expect(await listed(historyRows(page))).toEqual(statements.slice(0, 20).map(({ id }: { id: string }) => spanishStatementLink(id)));
  await page.getByRole("link", { name: "Página siguiente", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("lang") === "es-MX"
    && url.searchParams.get("after") === `owner-statements.${statements[19].id}`);
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(3);
  expect(await listed(historyRows(page))).toEqual(statements.slice(20).map(({ id }: { id: string }) => spanishStatementLink(id)));
  await expect(historyRows(page).locator(`a[href="${spanishStatementLink(statements[20].id)}"]`).getByText(mexicanDollars.format(0), { exact: true })).toBeVisible();
  await expect(historyRows(page).locator(`a[href="${spanishStatementLink(corrected.statementSnapshotId)}"]`).getByText("Versión 2", { exact: false })).toBeVisible();
  await historyRows(page).locator(`a[href="${earlierLink}"]`).click();
  await expect(page).toHaveURL(earlierLink);
  await expect(page.locator('article[lang="es-MX"]').getByRole("heading", { name: "Estado de cuenta del propietario de Handoff fixture primary", exact: true })).toBeVisible();
  await expect(page.locator('article[lang="es-MX"]').getByRole("link", { name: "Estados de cuenta", exact: true })).toHaveAttribute("href", spanishHistory);
  const summary = page.getByRole("region", { name: "Resumen financiero del estado de cuenta", exact: true });
  await expect(summary.locator("[data-financial-value]").first()).toHaveText(mexicanDollars.format(550));
  await expect(page.getByText(original.sha256Hex, { exact: true })).toBeVisible();
  const download = page.getByRole("link", { name: "Descargar CSV con encabezados en inglés", exact: true });
  await expect(download).toHaveAttribute("href", csvLink(original.statementSnapshotId));
  const csv = await page.request.get(csvLink(original.statementSnapshotId));
  expect(csv.status()).toBe(200);
  expect(await csv.body()).toEqual(originalCsvBytes);
  const contents = await csv.text();
  expect(contents).toContain(`Integrity SHA-256,${original.sha256Hex}`);
  expect(contents).toContain("Net owner position,550.00");

  await page.goBack();
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(3);
  await page.getByRole("link", { name: "Primera página", exact: true }).click();
  await expect(page).toHaveURL((url) => url.searchParams.get("lang") === "es-MX" && !url.searchParams.has("after"));
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(20);
  await page.goto(`${spanishHistory}&after=owner-statements.${siblingStatement.statementSnapshotId}`);
  await expect(page.getByText("Esta página de estados de cuenta no está disponible", { exact: true })).toBeVisible();
  await expect(historyRows(page)).toHaveCount(0);
  await page.getByRole("link", { name: "Volver a la primera página", exact: true }).click();
  await expect(page).toHaveURL(spanishHistory);
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(20);

  fixture.sql(`update public.organization_subscriptions set status='restricted' where organization_id=${fixture.org} and plan_code='pro';`);
  await page.reload();
  await expect(historyRows(page).getByRole("listitem")).toHaveCount(20);
  expect((await page.request.get(csvLink(original.statementSnapshotId))).status()).toBe(200);
  await page.goto(earlierLink);
  await expect(page.getByText("Sustituido · v1", { exact: true })).toBeVisible();
  const latest = page.getByRole("link", { name: "Ver la versión más reciente (v2)" });
  await expect(latest).toHaveAttribute("href", spanishStatementLink(corrected.statementSnapshotId));
  await latest.click();
  await expect(page).toHaveURL(spanishStatementLink(corrected.statementSnapshotId));
  await expect(page.getByText(corrected.sha256Hex, { exact: true })).toBeVisible();
  const previous = page.getByRole("link", { name: "Ver la versión anterior (v1)" });
  await expect(previous).toHaveAttribute("href", earlierLink);
  await previous.click();
  await expect(page).toHaveURL(earlierLink);
  await expect(page.getByText(original.sha256Hex, { exact: true })).toBeVisible();
  expect(await (await page.request.get(csvLink(original.statementSnapshotId))).body()).toEqual(originalCsvBytes);
  const otherOwner = await browser.newContext({ baseURL });
  try {
    const otherPage = await otherOwner.newPage();
    await signIn(otherPage, sibling.who.email, fixture.password, history);
    await expect(otherPage.getByRole("heading", { name: "Statement history", exact: true })).toBeVisible();
    expect(await listed(otherPage.getByRole("list", { name: "Finalized owner statements" }))).toEqual([statementLink(siblingStatement.statementSnapshotId)]);
    expect((await otherPage.request.get(earlierLink)).status()).toBe(404);
    expect((await otherPage.request.get(spanishStatementLink(corrected.statementSnapshotId))).status()).toBe(404);
    expect((await otherPage.request.get(csvLink(original.statementSnapshotId))).status()).toBe(404);
  } finally {
    await otherOwner.close();
  }
  expect(accountingState()).toBe(before);
  const output = testInfo.outputPath("owner-statement-history-evidence.json");
  await writeFile(output, JSON.stringify({ ownerSnapshots: statements.length, pageSizes: [20, 3],
    tiedPageBoundary: true, originalCsvMatched: true, zeroValueShown: true, unauthorizedCursorDenied: true,
    siblingReadDenied: true, restrictedPlanContinuity: true, accountingUnchanged: true,
    exactVersionNavigation: true, originalCsvBytesRetained: true, statementJourneyLocale: "es-MX", siblingDefaultLocale: "en-US",
    originalStatementSha256: original.sha256Hex, originalCsvSha256: createHash("sha256").update(originalCsvBytes).digest("hex"),
    originalCsvEnglishHeaders: true }, null, 2) + "\n");
  await testInfo.attach("owner statement history readback", { path: output, contentType: "application/json" });
});
