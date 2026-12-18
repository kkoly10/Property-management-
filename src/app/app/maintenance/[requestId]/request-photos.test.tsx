import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { RequestPhotos } from "./request-photos";

afterEach(cleanup);
const requestId = "20000000-0000-4000-8000-000000000001";
const photo = (n: number, availability: "available" | "checking" | "unavailable") => ({
  documentId: `30000000-0000-4000-8000-00000000000${n}`, mimeType: "image/jpeg", sizeBytes: 4096,
  uploadedAt: "2026-12-10T15:30:00Z", availability,
});

it("shows clean photos through the staff photo route and placeholders for the rest", () => {
  render(<RequestPhotos requestId={requestId} timeZone="America/Chicago"
    photos={[photo(1, "available"), photo(2, "checking"), photo(3, "unavailable")]} />);
  const image = screen.getByRole("img", { name: "Photo 1 from the resident, sent Dec 10, 2026, 9:30 AM CST" });
  expect(image).toHaveAttribute("src", `/api/v1/maintenance-requests/${requestId}/photos/${photo(1, "available").documentId}`);
  expect(image.closest("a")).toHaveAttribute("target", "_blank");
  expect(screen.getByText("Photo 2 is still being checked")).toBeTruthy();
  expect(screen.getByText("Photo 3 is not available")).toBeTruthy();
  expect(screen.getAllByRole("img")).toHaveLength(1);
});

it("says so when the list could not be read", () => {
  render(<RequestPhotos requestId={requestId} photos={null} />);
  expect(screen.getByText(/photos could not be loaded/)).toBeTruthy();
});
