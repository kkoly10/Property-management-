import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TourVerification } from "./verification";

const TOKEN = "a".repeat(64);
const mocks = vi.hoisted(() => ({ fetch: vi.fn() }));
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
  window.sessionStorage.clear();
  window.history.replaceState(null, "", `/tours/verify#token=${TOKEN}`);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("tour verification", () => {
  it("never verifies from GET alone", async () => {
    render(<TourVerification />);
    expect(await screen.findByRole("button", { name: "Verify my email" })).toBeEnabled();
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("");
  });

  it("verifies only after the visitor explicitly submits", async () => {
    mocks.fetch.mockResolvedValue(json({ verified: true, tourReference: "TOUR-ABC123", status: "requested" }));
    render(<TourVerification />);
    fireEvent.click(await screen.findByRole("button", { name: "Verify my email" }));
    await screen.findByText(/Your tour request is verified/);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({ token: TOKEN });
    expect(screen.getByText(/not confirmed until the landlord confirms one/i)).toBeInTheDocument();
  });

  it("keeps a working link working after a refresh removed the fragment", async () => {
    mocks.fetch.mockResolvedValue(json({ verified: true, tourReference: "TOUR-ABC123", status: "requested" }));
    const first = render(<TourVerification />);
    await screen.findByRole("button", { name: "Verify my email" });
    expect(window.location.hash).toBe("");
    first.unmount();

    render(<TourVerification />);
    fireEvent.click(await screen.findByRole("button", { name: "Verify my email" }));
    await screen.findByText(/Your tour request is verified/);
    expect(JSON.parse(mocks.fetch.mock.calls[0][1].body)).toEqual({ token: TOKEN });
  });

  it("says the link expired and forgets it when the server rejects it", async () => {
    mocks.fetch.mockResolvedValue(json({ verified: false, message: "This verification link is invalid or expired." }));
    const first = render(<TourVerification />);
    fireEvent.click(await screen.findByRole("button", { name: "Verify my email" }));
    expect(await screen.findByText("This link expired — request a new one")).toBeVisible();
    first.unmount();

    render(<TourVerification />);
    expect(await screen.findByText("This link expired — request a new one")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Verify my email" })).not.toBeInTheDocument();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("explains how to get a new link when the page opens without one", async () => {
    window.history.replaceState(null, "", "/tours/verify");
    render(<TourVerification />);
    expect(await screen.findByText("This link expired — request a new one")).toBeVisible();
    expect(screen.getByText(/send your tour request again/)).toBeVisible();
  });
});
