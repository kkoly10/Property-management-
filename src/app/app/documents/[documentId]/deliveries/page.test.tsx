import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import DocumentDeliveryHistoryPage from "./page";

const mock = vi.hoisted(() => ({ history: vi.fn(), context: vi.fn() }));
vi.mock("@/lib/data/operator-document-deliveries", () => ({ getOperatorDocumentDeliveryHistory: mock.history }));
vi.mock("@/lib/organization/context", () => ({ getActiveOrganizationId: mock.context }));

const org = "b83848ed-e632-44bc-8aa6-3314d6b581f7";
const doc = "9eec2958-f8f4-4ee6-878a-a098d7b4e17c";
const receipt = "5fd80bd3-88c8-4b71-a230-05687d36a033";
const other = "bdaf95b4-4772-4f4a-9380-70d753e7ff00";
const path = `/app/documents/${doc}/deliveries`;
const createdAt = "2026-06-01T08:00:00.000Z";
const email = { channel: "email", versionNumber: 2, deliveryId: receipt, documentStatus: "sent", recipientKind: "resident",
  createdAt, documentDeliveredAt: null, emailStatus: "accepted", emailStatusAt: createdAt };

beforeEach(() => {
  vi.resetAllMocks();
  mock.context.mockResolvedValue(org);
});
afterEach(cleanup);

it("shows independent portal and mail wording and reaches exact receipts from a stable page", async () => {
  mock.history.mockResolvedValue({ mode: "ready", total: 32, nextId: receipt, documentTitle: "Repair access instructions", items: [
    email, { ...email, deliveryId: other, versionNumber: 1, channel: "portal", documentStatus: "delivered",
      documentDeliveredAt: createdAt, emailStatus: null, emailStatusAt: null },
  ] });
  render(await DocumentDeliveryHistoryPage({ params: Promise.resolve({ documentId: doc }), searchParams: Promise.resolve({}) }));
  expect(mock.history).toHaveBeenCalledWith(org, doc, null, null);
  expect(screen.getByText("32 recorded deliveries")).toBeVisible();
  expect(screen.getByText("Accepted by email provider")).toBeVisible();
  expect(screen.getByText("Published to portal")).toBeVisible();
  expect(screen.queryByText("Delivered to mail server")).not.toBeInTheDocument();
  expect(screen.getByRole("link", { name: "View delivery status for version 2, email notification" })).toHaveAttribute("href", `${path}?delivery=${receipt}`);
  expect(screen.getByRole("link", { name: "Next page" })).toHaveAttribute("href", `${path}?view=deliveries&after=deliveries.${receipt}`);
});

it.each([["delivered", "Delivered to mail server"], ["bounced", "Email bounced"], ["failed", "Email delivery failed"]])(
  "shows the exact %s outcome without making an access or signature claim", async (status, label) => {
    mock.history.mockResolvedValue({ mode: "ready", total: null, nextId: null, documentTitle: "Repair access instructions",
      items: [{ ...email, emailStatus: status }] });
    render(await DocumentDeliveryHistoryPage({ params: Promise.resolve({ documentId: doc }), searchParams: Promise.resolve({ delivery: receipt }) }));
    expect(mock.history).toHaveBeenCalledWith(org, doc, null, receipt);
    expect(screen.getByText(label)).toBeVisible();
    expect(screen.queryByText("Published to portal")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All deliveries" })).toHaveAttribute("href", path);
  },
);
