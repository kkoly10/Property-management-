import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AddInterestForm } from "./[ownerEntityId]/add-interest-form";
import { CreateOwnerForm } from "./create-owner-form";
import { ownerReviewActorHeader } from "./review-actor-header";

const { refresh } = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

const id = (n: number) => `c1000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const actorId = id(1), organizationId = id(2), propertyId = id(3), ownerEntityId = id(4);
const request = vi.fn();
const owner = (actor = actorId, workspace = organizationId) => <CreateOwnerForm organizationId={workspace} actorId={actor} disabled={false} />;
const property = { propertyId, propertyName: "Fixture property" };
const interest = (actor = actorId, workspace = organizationId) => <AddInterestForm organizationId={workspace} actorId={actor}
  ownerEntityId={ownerEntityId} properties={[property]} guidedProperty={property} disabled={false} />;

beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("fetch", request); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("preserves an owner draft and its original request until the same selected workspace and actor return", async () => {
  request.mockResolvedValueOnce(Response.json({ code: "REVIEW_SCOPE_CHANGED", error: "The workspace changed." }, { status: 409 }))
    .mockResolvedValueOnce(Response.json({ ownerEntityId }, { status: 201 }));
  const { rerender } = render(owner());
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Private draft name" } });
  rerender(owner(id(5)));
  expect(screen.getByText("Owner draft unavailable")).toBeVisible();
  expect(screen.queryByLabelText("Name")).not.toBeInTheDocument();
  expect(request).not.toHaveBeenCalled();

  rerender(owner());
  expect(screen.getByLabelText("Name")).toHaveValue("Private draft name");
  fireEvent.click(screen.getByRole("button", { name: "Add owner" }));
  expect(await screen.findByText("The workspace changed.")).toBeVisible();
  rerender(owner(actorId, id(6)));
  expect(screen.queryByRole("button", { name: "Add owner" })).not.toBeInTheDocument();
  expect(refresh).not.toHaveBeenCalled();

  rerender(owner());
  fireEvent.click(screen.getByRole("button", { name: "Add owner" }));
  expect(await screen.findByText("Private draft name added")).toBeVisible();
  const [path, first] = request.mock.calls[0];
  expect(path).toBe("/api/v1/owners");
  expect(first.headers[ownerReviewActorHeader]).toBe(actorId);
  expect(JSON.parse(first.body)).toEqual({ organizationId, displayName: "Private draft name", entityType: "person" });
  expect(request.mock.calls[1]).toEqual([path, first]);
  expect(refresh).toHaveBeenCalledOnce();
});

it("retries an uncertain exact interest with the same body, accepted fraction, dates, and idempotency key", async () => {
  request.mockRejectedValueOnce(new Error("Response lost"))
    .mockResolvedValueOnce(Response.json({ ownershipInterestId: id(7) }, { status: 201 }));
  const { rerender } = render(interest());
  fireEvent.change(screen.getByLabelText("Share (%)"), { target: { value: "60.123456" } });
  fireEvent.change(screen.getByLabelText("Effective from"), { target: { value: "2026-01-02" } });
  fireEvent.change(screen.getByLabelText(/Effective to/), { target: { value: "2026-02-03" } });
  fireEvent.click(screen.getByRole("button", { name: "Add interest" }));
  expect(await screen.findByText("Interest result unconfirmed")).toBeVisible();
  expect(screen.getByLabelText("Share (%)")).toBeDisabled();
  expect(refresh).not.toHaveBeenCalled();

  rerender(interest(id(8), id(9)));
  expect(screen.getByText("Ownership draft unavailable")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Retry same request" })).not.toBeInTheDocument();
  rerender(interest());
  expect(screen.getByLabelText("Share (%)")).toHaveValue("60.123456");
  fireEvent.click(screen.getByRole("button", { name: "Retry same request" }));
  expect(await screen.findByText("Interest recorded")).toBeVisible();

  const [path, first] = request.mock.calls[0];
  expect(path).toBe("/api/v1/ownership-interests");
  expect(first.headers[ownerReviewActorHeader]).toBe(actorId);
  expect(JSON.parse(first.body)).toEqual({ organizationId, propertyId, ownerEntityId, ownershipFraction: 0.60123456,
    effectiveFrom: "2026-01-02", effectiveTo: "2026-02-03" });
  expect(request.mock.calls[1]).toEqual([path, first]);
  expect(refresh).toHaveBeenCalledOnce();
});
