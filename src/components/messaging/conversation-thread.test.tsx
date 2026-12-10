import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConversationThread } from "./conversation-thread";

const mocks = vi.hoisted(() => ({ fetch: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));

const conversationId = "a1000000-0000-4000-8000-000000000001";
const messageId = "a1000000-0000-4000-8000-000000000002";
const otherConversationId = "a1000000-0000-4000-8000-000000000003";
const draft = "I can meet the technician tomorrow.";
const receipt = { conversationId, messageId, bodyText: draft, sentAt: "2026-12-10T20:00:01.123456+00:00", conversationVersion: 3 };
const response = (value: unknown, status = 201) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => value,
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  { presentation: "default", field: "Message", send: "Send" },
  { presentation: "owner", field: "Reply to the property team", send: "Send reply" },
] as const)("keeps the exact body and key when $presentation loses a successful send receipt", async ({ presentation, field, send }) => {
  mocks.fetch.mockRejectedValueOnce(new TypeError("Synthetic connection interruption")).mockResolvedValueOnce(response(receipt));
  render(<ConversationThread {...{ conversationId, presentation }} messages={[]} disabled={false} />);

  const box = screen.getByRole("textbox", { name: field });
  fireEvent.change(box, { target: { value: `  ${draft}  ` } });
  fireEvent.click(screen.getByRole("button", { name: send }));

  expect(await screen.findByRole("alert")).toHaveTextContent("The send could not be confirmed.");
  expect(box).toHaveValue(`  ${draft}  `);
  expect(box).toHaveAttribute("readonly");
  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(mocks.fetch).toHaveBeenLastCalledWith(`/api/v1/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": expect.stringMatching(/^[0-9a-f-]{36}$/) },
    body: JSON.stringify({ bodyText: draft }),
  });

  fireEvent.click(screen.getByRole("button", { name: "Confirm send" }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[0]);
  expect(box).toHaveValue("");
  expect(box).not.toHaveAttribute("readonly");
});

it.each([
  ["missing receipt", null],
  ["different conversation", { ...receipt, conversationId: otherConversationId }],
  ["different body", { ...receipt, bodyText: "Another reply." }],
  ["invalid message ID", { ...receipt, messageId: "missing" }],
] as const)("keeps the reply after a successful HTTP status with %s", async (_, invalidReceipt) => {
  mocks.fetch.mockResolvedValueOnce(response(invalidReceipt));
  render(<ConversationThread conversationId={conversationId} messages={[]} disabled={false} />);

  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: draft } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));

  expect(await screen.findByRole("alert")).toHaveTextContent("The send could not be confirmed.");
  expect(box).toHaveValue(draft);
  expect(box).toHaveAttribute("readonly");
  expect(screen.getByRole("button", { name: "Confirm send" })).toBeEnabled();
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("allows editing after a definite fresh rejection and uses a new key for the changed draft", async () => {
  const edited = "I can meet the technician next week.";
  mocks.fetch
    .mockResolvedValueOnce(response({ code: "INVALID_MESSAGE_BODY", error: "Check the message and try again." }, 400))
    .mockResolvedValueOnce(response({ ...receipt, bodyText: edited }));
  render(<ConversationThread conversationId={conversationId} messages={[]} disabled={false} />);

  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: draft } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Check the message and try again.");
  expect(box).toHaveValue(draft);
  expect(box).not.toHaveAttribute("readonly");
  expect(mocks.refresh).not.toHaveBeenCalled();

  fireEvent.change(box, { target: { value: edited } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(mocks.fetch.mock.calls[0][1].headers["Idempotency-Key"]).not.toEqual(mocks.fetch.mock.calls[1][1].headers["Idempotency-Key"]);
  expect(mocks.fetch.mock.calls[1][1].body).toBe(JSON.stringify({ bodyText: edited }));
});

it("does not turn a missing database result or a subsequent sign-in rejection into a fresh send", async () => {
  mocks.fetch
    .mockResolvedValueOnce(response({ error: "The message could not be sent." }, 422))
    .mockResolvedValueOnce(response({ error: "Sign in to send a message.", code: "AUTHENTICATION_REQUIRED" }, 401))
    .mockResolvedValueOnce(response(receipt));
  render(<ConversationThread conversationId={conversationId} messages={[]} disabled={false} />);
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: draft } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The send could not be confirmed.");

  fireEvent.click(screen.getByRole("button", { name: "Confirm send" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Your original reply is still unconfirmed.");
  expect(box).toHaveAttribute("readonly");
  fireEvent.click(screen.getByRole("button", { name: "Confirm send" }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[0]);
  expect(mocks.fetch.mock.calls[2]).toEqual(mocks.fetch.mock.calls[0]);
});

it("permits only a previously submitted replay when the conversation closes", async () => {
  mocks.fetch.mockRejectedValueOnce(new TypeError("Synthetic connection interruption")).mockResolvedValueOnce(response(receipt));
  const thread = (disabled: boolean) => <ConversationThread {...{ conversationId, disabled }} messages={[]} />;
  const view = render(thread(true));
  const box = screen.getByRole("textbox", { name: "Message" });
  expect(box).toBeDisabled();

  view.rerender(thread(false));
  fireEvent.change(box, { target: { value: draft } });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("The send could not be confirmed.");
  view.rerender(thread(true));
  expect(box).toHaveAttribute("readonly");
  fireEvent.click(screen.getByRole("button", { name: "Confirm send" }));

  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[0]);
  expect(box).toBeDisabled();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
});
