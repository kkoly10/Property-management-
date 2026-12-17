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
const livingComposerCases = [
  {
    presentation: "default", locale: "en-US", field: "Message", send: "Send", confirm: "Confirm send",
    uncertain: "The send could not be confirmed.", invalid: "Check the message and try again.",
    stillUnconfirmed: "Sign in to send a message. Your original reply is still unconfirmed.", closed: "This conversation is closed.",
  },
  {
    presentation: "default", locale: "es-MX", field: "Mensaje", send: "Enviar", confirm: "Confirmar envío",
    uncertain: "No se pudo confirmar el envío.", invalid: "Revisa el mensaje e inténtalo de nuevo.",
    stillUnconfirmed: "Inicia sesión para enviar un mensaje. Tu mensaje original sigue sin confirmarse.", closed: "Esta conversación está cerrada.",
  },
] as const;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", mocks.fetch);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ...livingComposerCases,
  { ...livingComposerCases[0], presentation: "owner", field: "Reply to the property team", send: "Send reply" },
] as const)("keeps the exact body and key when $presentation $locale loses a successful send receipt", async ({
  presentation, locale, field, send, confirm, uncertain,
}) => {
  mocks.fetch.mockRejectedValueOnce(new TypeError("Synthetic connection interruption")).mockResolvedValueOnce(response(receipt));
  render(<ConversationThread {...{ conversationId, presentation }} messages={[]} disabled={false} readLocale={locale} />);

  const box = screen.getByRole("textbox", { name: field });
  if (locale === "es-MX") expect(box.closest("form")).toHaveAttribute("lang", "es-MX");
  fireEvent.change(box, { target: { value: `  ${draft}  ` } });
  fireEvent.click(screen.getByRole("button", { name: send }));

  expect(await screen.findByRole("alert")).toHaveTextContent(uncertain);
  expect(box).toHaveValue(`  ${draft}  `);
  expect(box).toHaveAttribute("readonly");
  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(mocks.fetch).toHaveBeenLastCalledWith(`/api/v1/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": expect.stringMatching(/^[0-9a-f-]{36}$/) },
    body: JSON.stringify({ bodyText: draft }),
  });

  fireEvent.click(screen.getByRole("button", { name: confirm }));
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

it.each(livingComposerCases)("allows editing after a definite fresh rejection in $locale and gives the changed draft a new key", async ({
  locale, field, send, invalid,
}) => {
  const edited = "I can meet the technician next week.";
  mocks.fetch
    .mockResolvedValueOnce(response({ code: "INVALID_MESSAGE_BODY", error: "Check the message and try again." }, 400))
    .mockResolvedValueOnce(response({ ...receipt, bodyText: edited }));
  render(<ConversationThread conversationId={conversationId} messages={[]} disabled={false} readLocale={locale} />);

  const box = screen.getByRole("textbox", { name: field });
  fireEvent.change(box, { target: { value: draft } });
  fireEvent.click(screen.getByRole("button", { name: send }));
  expect(await screen.findByRole("alert")).toHaveTextContent(invalid);
  expect(box).toHaveValue(draft);
  expect(box).not.toHaveAttribute("readonly");
  expect(mocks.refresh).not.toHaveBeenCalled();

  fireEvent.change(box, { target: { value: edited } });
  fireEvent.click(screen.getByRole("button", { name: send }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(mocks.fetch.mock.calls[0][1].headers["Idempotency-Key"]).not.toEqual(mocks.fetch.mock.calls[1][1].headers["Idempotency-Key"]);
  expect(mocks.fetch.mock.calls[1][1].body).toBe(JSON.stringify({ bodyText: edited }));
});

it.each(livingComposerCases)("keeps the original send after an unconfirmed result and a later sign-in rejection in $locale", async ({
  locale, field, send, confirm, uncertain, stillUnconfirmed,
}) => {
  mocks.fetch
    .mockResolvedValueOnce(response({ error: "The message could not be sent." }, 422))
    .mockResolvedValueOnce(response({ error: "Sign in to send a message.", code: "AUTHENTICATION_REQUIRED" }, 401))
    .mockResolvedValueOnce(response(receipt));
  render(<ConversationThread conversationId={conversationId} messages={[]} disabled={false} readLocale={locale} />);
  const box = screen.getByRole("textbox", { name: field });
  fireEvent.change(box, { target: { value: draft } });
  fireEvent.click(screen.getByRole("button", { name: send }));
  expect(await screen.findByRole("alert")).toHaveTextContent(uncertain);

  fireEvent.click(screen.getByRole("button", { name: confirm }));
  expect(await screen.findByRole("alert")).toHaveTextContent(stillUnconfirmed);
  expect(box).toHaveAttribute("readonly");
  fireEvent.click(screen.getByRole("button", { name: confirm }));
  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[0]);
  expect(mocks.fetch.mock.calls[2]).toEqual(mocks.fetch.mock.calls[0]);
});

it.each(livingComposerCases)("permits only a previously submitted replay when a conversation closes in $locale", async ({
  locale, field, send, confirm, uncertain, closed,
}) => {
  mocks.fetch.mockRejectedValueOnce(new TypeError("Synthetic connection interruption")).mockResolvedValueOnce(response(receipt));
  const thread = (disabled: boolean) => <ConversationThread {...{ conversationId, disabled }} messages={[]} readLocale={locale} />;
  const view = render(thread(true));
  const box = screen.getByRole("textbox", { name: field });
  expect(box).toBeDisabled();
  expect(box).toHaveAttribute("placeholder", closed);

  view.rerender(thread(false));
  fireEvent.change(box, { target: { value: draft } });
  fireEvent.click(screen.getByRole("button", { name: send }));
  expect(await screen.findByRole("alert")).toHaveTextContent(uncertain);
  view.rerender(thread(true));
  expect(box).toHaveAttribute("readonly");
  fireEvent.click(screen.getByRole("button", { name: confirm }));

  await waitFor(() => expect(mocks.refresh).toHaveBeenCalledOnce());
  expect(mocks.fetch.mock.calls[1]).toEqual(mocks.fetch.mock.calls[0]);
  expect(box).toBeDisabled();
  expect(screen.getByRole("button", { name: send })).toBeDisabled();
});
