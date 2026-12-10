import { expect, test } from "@playwright/test";
import { quote } from "../scripts/maintenance-postgres-fixture.mjs";
import { seedOperatorResidentDirectoryTenancies } from "../scripts/operator-resident-directory-fixture.mjs";
import { localOnboardingOrigin } from "../src/test/local-onboarding-config";
import { prepareLocalMaintenance, signIn } from "./maintenance-fixture";

type Entry = { personId: string; tenancyId: string };
const path = "/app/residents";
const closeout = (tenancyId: string) => `/app/tenancies/${tenancyId}/closeout`;
const after = (entry: Entry) => `${path}?view=all&after=all.${entry.personId}.${entry.tenancyId}`;

test("a scoped operator pages tied resident names and opens the exact tenancy", async ({ page, baseURL }, testInfo) => {
  expect(baseURL).toBe(localOnboardingOrigin);
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = await prepareLocalMaintenance();
  const { predecessor, password, org, property, separateProperty, episode, read } = fixture;
  const original = read<{ personId: string; householdId: string }>(`select jsonb_build_object('personId',person_id,'householdId',household_id)
    from public.household_members where organization_id=${org} and household_id=${quote(episode.householdId)};`);
  const tied: Entry[] = seedOperatorResidentDirectoryTenancies(fixture, property, 25, "Tied");
  const [outside]: Entry[] = seedOperatorResidentDirectoryTenancies(fixture, quote(separateProperty), 1, "Hidden neighbor");
  const [scheduled]: Entry[] = seedOperatorResidentDirectoryTenancies(fixture, property, 1, "Household successor", original.householdId);
  const known = { personId: original.personId, tenancyId: episode.tenancyId };
  const expected = [known, { personId: original.personId, tenancyId: scheduled.tenancyId }]
    .sort((left, right) => left.tenancyId.localeCompare(right.tenancyId))
    .concat(tied.toSorted((left, right) => left.personId.localeCompare(right.personId)));
  expect(expected).toHaveLength(27);

  const residents = page.getByRole("list", { name: "Resident tenancies" });
  const tenancyLinks = residents.getByRole("link", { name: /^Open tenancy for/ });
  const links = () => tenancyLinks.evaluateAll((items) => items.map((item) => item.getAttribute("href")));
  const filters = page.getByRole("navigation", { name: "Queue filters" });
  const all = filters.getByRole("link", { name: "All (27)", exact: true });
  const current = filters.getByRole("link", { name: "Current (20)", exact: true });
  const nextHouseholds = filters.getByRole("link", { name: "Scheduled (7)", exact: true });
  const nextPage = page.getByRole("navigation", { name: "Resident pages" }).getByRole("link", { name: "Next page", exact: true });

  await test.step("keep scope-wide counts and exact IDs across tied-name pages", async () => {
    await signIn(page, predecessor.email, password, path);
    await expect(all).toHaveAttribute("aria-current", "page");
    await expect(current).toBeVisible();
    await expect(nextHouseholds).toBeVisible();
    await expect(residents.getByRole("listitem")).toHaveCount(25);
    await expect.poll(links).toEqual(expected.slice(0, 25).map((entry) => closeout(entry.tenancyId)));
    await expect(residents.getByText("Hidden neighbor Resident", { exact: true })).toHaveCount(0);
    await expect(nextPage).toHaveAttribute("href", after(expected[24]));
    await nextPage.click();
    await expect(page).toHaveURL(`${baseURL}${after(expected[24])}`);
    await expect(residents.getByRole("listitem")).toHaveCount(2);
    await expect.poll(links).toEqual(expected.slice(25).map((entry) => closeout(entry.tenancyId)));
    await expect(all).toBeVisible();
    await expect(current).toBeVisible();
    await expect(nextHouseholds).toBeVisible();
    await expect(nextPage).toHaveCount(0);

    const exact = expected[26].tenancyId;
    const unitCode = `Tied-${tied.findIndex(({ tenancyId }) => tenancyId === exact) + 1}`;
    const open = residents.getByRole("link", { name: `Open tenancy for Tied Resident, unit ${unitCode}`, exact: true });
    await expect(open).toHaveAttribute("href", closeout(exact));
    await open.click();
    await expect(page).toHaveURL(`${baseURL}${closeout(exact)}`);
    await expect(page.getByRole("heading", { name: "Tenancy closeout", exact: true })).toBeVisible();
    await expect(page.getByText(`Tied household ${unitCode.slice(5)} · Handoff fixture primary · ${unitCode}`, { exact: true })).toBeVisible();
  });

  await test.step("keep the same resident's current and scheduled episodes distinct", async () => {
    await page.goto(path);
    await current.click();
    await expect(current).toHaveAttribute("aria-current", "page");
    const thisEpisode = residents.getByRole("link", { name: "Open tenancy for Fixture Resident, unit 101", exact: true });
    const nextEpisode = residents.getByRole("link", { name: "Open tenancy for Fixture Resident, unit Household successor-1", exact: true });
    await expect(residents.getByRole("listitem")).toHaveCount(20);
    await expect(thisEpisode).toHaveAttribute("href", closeout(known.tenancyId));
    await expect(residents.getByRole("listitem").filter({ has: thisEpisode }).getByText("active", { exact: true })).toBeVisible();
    await expect(nextEpisode).toHaveCount(0);
    await nextHouseholds.click();
    await expect(nextHouseholds).toHaveAttribute("aria-current", "page");
    await expect(residents.getByRole("listitem")).toHaveCount(7);
    await expect(nextEpisode).toHaveAttribute("href", closeout(scheduled.tenancyId));
    await expect(residents.getByRole("listitem").filter({ has: nextEpisode }).getByText("scheduled", { exact: true })).toBeVisible();
    await expect(thisEpisode).toHaveCount(0);
  });

  await test.step("reject a real cursor and detail from a neighboring property", async () => {
    await page.goto(after(outside));
    await expect(page.getByText("Resident page unavailable", { exact: true })).toBeVisible();
    await expect(all).toHaveText("All (27)");
    await expect(residents).toHaveCount(0);
    expect(await page.content()).not.toContain("hidden-neighbor-");
    await page.getByRole("link", { name: "Return to the first page", exact: true }).click();
    await expect(page).toHaveURL(`${baseURL}${path}?view=all`);
    await expect(residents.getByRole("listitem")).toHaveCount(25);
    await page.goto(closeout(outside.tenancyId));
    await expect(page.getByText("This page could not be found.", { exact: true })).toBeVisible();
    await expect(page.getByText("Hidden neighbor household 1", { exact: false })).toHaveCount(0);
  });

  await testInfo.attach("resident directory pagination and scope", {
    body: JSON.stringify({ authorized: 27, tiedNames: 25, pageSizes: [25, 2], current: 20, scheduled: 7,
      sameHouseholdSeparateEpisodes: true, exactOlderPageTenancy: true, neighborCursorAndDetailDenied: true }, null, 2),
    contentType: "application/json",
  });
});
