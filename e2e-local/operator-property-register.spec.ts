import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

const path = "/app/properties";

test("the property register pages tied names, keeps full totals and opens the exact archived property", async ({ browser, baseURL }) => {
  const { admin, predecessor, password, org, property, primaryProperty, separateProperty, read, sql } = await prepareLocalMaintenance();
  const archivedName = "ZZZ Retained property";
  sql(`update public.properties set status='active' where id=${property};
    update public.properties set name=${quote(archivedName)},status='archived' where id=${quote(separateProperty)};
    insert into public.properties(organization_id,operating_entity_id,accounting_book_id,country_profile_id,
      name,property_type,country_code,locality,address_line1,time_zone,status)
    select organization_id,operating_entity_id,accounting_book_id,country_profile_id,
      'Portfolio fixture',property_type,country_code,locality,'Fixture Street '||n,time_zone,'archived'
    from public.properties cross join generate_series(1,30) as sequence(n) where id=${property};
    insert into public.units(organization_id,property_id,unit_code,operational_status)
    select ${org},${property},'Fixture-'||n,'active' from generate_series(1,1024) as sequence(n);`);
  const archivedIds = read<string[]>(`select jsonb_agg(id order by name,id) from public.properties
    where organization_id=${org} and status='archived';`);
  expect(archivedIds).toHaveLength(31);
  expect(archivedIds.at(-1)).toBe(separateProperty);

  const [adminContext, scopedContext] = await Promise.all([
    browser.newContext({ baseURL, viewport: { width: 1100, height: 900 } }),
    browser.newContext({ baseURL, viewport: { width: 390, height: 844 } }),
  ]);
  try {
    const adminPage = await adminContext.newPage();
    await signIn(adminPage, admin.email, password, path);
    await expect(adminPage.getByRole("link", { name: "All (32)", exact: true })).toHaveAttribute("aria-current", "page");
    const table = adminPage.getByRole("table");
    await expect(table.getByRole("row").filter({ hasText: "Handoff fixture primary" }).getByRole("cell", { name: "1025", exact: true })).toBeVisible();
    const archivedFilter = adminPage.getByRole("link", { name: "Archived (31)", exact: true });
    await archivedFilter.click();
    await expect(archivedFilter).toHaveAttribute("aria-current", "page");
    const pageIds = () => table.getByRole("link").evaluateAll((links) => links.map((link) => link.getAttribute("href")?.split("/").at(-1)));
    await expect(table.getByRole("link")).toHaveCount(25);
    expect(await pageIds()).toEqual(archivedIds.slice(0, 25));
    const nextLink = adminPage.getByRole("link", { name: "Next page", exact: true });
    const nextPath = await nextLink.getAttribute("href");
    expect(nextPath).toBeTruthy();
    await nextLink.click();
    await expect(table.getByRole("link")).toHaveCount(6);
    expect(await pageIds()).toEqual(archivedIds.slice(25));
    await expect(adminPage.getByRole("link", { name: "Archived (31)", exact: true })).toHaveAttribute("aria-current", "page");
    await table.getByRole("link", { name: `Open ${archivedName}`, exact: true }).click();
    await expect(adminPage).toHaveURL(`${baseURL}${path}/${separateProperty}`);
    await expect(adminPage.getByRole("heading", { name: archivedName, exact: true })).toBeVisible();

    const scopedPage = await scopedContext.newPage();
    await signIn(scopedPage, predecessor.email, password, path);
    await expect(scopedPage.getByRole("link", { name: "All (1)", exact: true })).toBeVisible();
    await expect(scopedPage.getByRole("link", { name: /Handoff fixture primary.*1025 units/ })).toHaveAttribute("href", `${path}/${primaryProperty}`);
    await scopedPage.goto(nextPath!);
    await expect(scopedPage.getByText("Property page unavailable", { exact: true })).toBeVisible();
    await expect(scopedPage.getByRole("link", { name: "Archived (0)", exact: true })).toBeVisible();
    await scopedPage.goto(`${path}/${separateProperty}`);
    await expect(scopedPage.getByText("This page could not be found.", { exact: true })).toBeVisible();
    await expect(scopedPage.getByRole("heading", { name: archivedName, exact: true })).toHaveCount(0);

    sql(`update public.properties set status='inactive' where id=${quote(archivedIds[24])};`);
    await adminPage.goto(nextPath!);
    await expect(adminPage.getByText("Property page unavailable", { exact: true })).toBeVisible();
    await expect(adminPage.getByRole("link", { name: "Archived (30)", exact: true })).toBeVisible();
    await adminPage.getByRole("link", { name: "Return to the first page", exact: true }).click();
    await expect(table.getByRole("link")).toHaveCount(25);
  } finally {
    await Promise.all([adminContext.close(), scopedContext.close()]);
  }
});
