import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ApplicationVerification } from "./verification";

const TOKEN = "b".repeat(64);
const REFERENCE = "APP-0123456789AB";
const fetchMock = vi.fn();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("rental application verification", () => {
  it("removes the fragment and still verifies after a refresh", async () => {
    window.history.replaceState(null, "", `/applications/verify#token=${TOKEN}`);
    fetchMock.mockResolvedValue(json({ verified: true, accessGranted: true, applicationReference: REFERENCE, message: "Your application is verified." }));
    const first = render(<ApplicationVerification />);
    await screen.findByRole("button", { name: "Verify my email" });
    expect(window.location.hash).toBe("");
    first.unmount();

    render(<ApplicationVerification />);
    fireEvent.click(await screen.findByRole("button", { name: "Verify my email" }));
    expect(await screen.findByText("Application verified")).toBeVisible();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/rental-applications/verify");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token: TOKEN });
  });

  it("remembers that a refreshed link was a recovery link and forgets it once used", async () => {
    window.history.replaceState(null, "", `/applications/verify#recovery=${TOKEN}`);
    fetchMock.mockResolvedValue(json({ verified: true, accessGranted: true, applicationReference: REFERENCE, message: "You can now view your application on this browser." }));
    const first = render(<ApplicationVerification />);
    await screen.findByRole("button", { name: "Recover my access" });
    first.unmount();

    const second = render(<ApplicationVerification />);
    fireEvent.click(await screen.findByRole("button", { name: "Recover my access" }));
    expect(await screen.findByText("Application access recovered")).toBeVisible();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/v1/rental-applications/recover/confirm");
    second.unmount();

    render(<ApplicationVerification />);
    expect(await screen.findByText("This link expired — request a new one")).toBeVisible();
    expect(screen.getByRole("link", { name: "Request a new recovery link" })).toHaveAttribute("href", "/applications");
  });

  it("shows the new-link path when the server says the link is invalid or expired", async () => {
    window.history.replaceState(null, "", `/applications/verify#token=${TOKEN}`);
    fetchMock.mockResolvedValue(json({ verified: false, message: "This verification link is invalid or expired." }));
    render(<ApplicationVerification />);
    fireEvent.click(await screen.findByRole("button", { name: "Verify my email" }));
    expect(await screen.findByText("This link expired — request a new one")).toBeVisible();
    expect(screen.getByText(/submit your application again/)).toBeVisible();
    expect(window.sessionStorage.length).toBe(0);
  });

  it("keeps the link for a retry after a temporary failure", async () => {
    window.history.replaceState(null, "", `/applications/verify#token=${TOKEN}`);
    fetchMock
      .mockResolvedValueOnce(json({ verified: false, message: "Verification is temporarily unavailable." }, 503))
      .mockResolvedValueOnce(json({ verified: true, accessGranted: true, applicationReference: REFERENCE }));
    render(<ApplicationVerification />);
    fireEvent.click(await screen.findByRole("button", { name: "Verify my email" }));
    expect(await screen.findByText("Verification is temporarily unavailable.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Verify my email" }));
    expect(await screen.findByText("Application verified")).toBeVisible();
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ token: TOKEN });
  });
});
