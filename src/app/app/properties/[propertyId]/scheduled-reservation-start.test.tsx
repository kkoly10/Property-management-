import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ScheduledReservationStart } from "./scheduled-reservation-start";

afterEach(cleanup);

it("shows both recorded dates when the scheduled window ended", () => {
  render(<ScheduledReservationStart startOn="2026-12-01" endOn="2026-12-10" localToday="2026-12-11" />);
  expect(screen.getByText("Recorded reservation start 2026-12-01", { exact: true })).toBeVisible();
  expect(screen.getByText("Scheduled start window ended 2026-12-10", { exact: true })).toBeVisible();
});

it.each(["2026-12-11", null, undefined])("uses a recorded date when the end is still inclusive, open or absent (%s)", (endOn) => {
  render(<ScheduledReservationStart startOn="2026-12-01" endOn={endOn} localToday="2026-12-11" />);
  expect(screen.getByText("Recorded reservation start 2026-12-01", { exact: true })).toBeVisible();
  expect(screen.queryByText(/window ended/)).toBeNull();
});

it("leaves a future reservation visible and falls back to the recorded date on an older projection", () => {
  const values = { startOn: "2026-12-18", localToday: "2026-12-11" };
  const { rerender } = render(<ScheduledReservationStart {...values} endOn="2026-12-31" />);
  expect(screen.getByText("Scheduled start 2026-12-18", { exact: true })).toBeVisible();
  rerender(<ScheduledReservationStart {...values} />);
  expect(screen.getByText("Recorded reservation start 2026-12-18", { exact: true })).toBeVisible();
});
