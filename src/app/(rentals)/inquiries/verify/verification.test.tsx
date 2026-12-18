import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InquiryVerification } from "./verification";

const fetchMock = vi.fn();
const token = "a".repeat(64);
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/inquiries/verify#token=" + token);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("rental inquiry verification", () => {
  it("does not verify on page load and consumes the fragment only on explicit action", async () => {
    fetchMock.mockResolvedValue(json({ verified: true, inquiryReference: "INQ-ABC123", status: "open" }));

    render(<InquiryVerification />);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#token=" + token);

    fireEvent.click(screen.getByRole("button", { name: "Verify my email" }));
    await screen.findByText("Your question is verified");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe("");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ token });
  });

  it("keeps the token in memory for a retry after a temporary failure", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ verified: false, message: "Verification is temporarily unavailable." }, 503))
      .mockResolvedValueOnce(json({ verified: true, inquiryReference: "INQ-ABC123", status: "open" }));

    render(<InquiryVerification />);
    fireEvent.click(screen.getByRole("button", { name: "Verify my email" }));
    await screen.findByText("Verification is temporarily unavailable.");
    expect(window.location.hash).toBe("");

    fireEvent.click(screen.getByRole("button", { name: "Verify my email" }));
    await screen.findByText("Your question is verified");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ token });
  });

  it("still verifies after a refresh removed the fragment", async () => {
    fetchMock
      .mockResolvedValueOnce(json({ verified: false, message: "Verification is temporarily unavailable." }, 503))
      .mockResolvedValueOnce(json({ verified: true, inquiryReference: "INQ-ABC123", status: "open" }));
    const first = render(<InquiryVerification />);
    fireEvent.click(screen.getByRole("button", { name: "Verify my email" }));
    await screen.findByText("Verification is temporarily unavailable.");
    first.unmount();

    render(<InquiryVerification />);
    fireEvent.click(screen.getByRole("button", { name: "Verify my email" }));
    await screen.findByText("Your question is verified");
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ token });
  });

  it("says the link expired when the server rejects it or no link is present", async () => {
    fetchMock.mockResolvedValue(json({ verified: false, message: "This verification link is invalid or expired." }));
    const first = render(<InquiryVerification />);
    fireEvent.click(screen.getByRole("button", { name: "Verify my email" }));
    expect(await screen.findByText("This link expired — request a new one")).toBeVisible();
    expect(screen.getByText(/send your question again/)).toBeVisible();
    first.unmount();

    render(<InquiryVerification />);
    fireEvent.click(screen.getByRole("button", { name: "Verify my email" }));
    expect(await screen.findByText("This link expired — request a new one")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
