import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PushDeviceSwitch } from "./push-device-switch";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const publicKey = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
const endpoint = "https://fcm.googleapis.com/fcm/send/device-1";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  // jsdom has no push support; the tests that add it remove it again here.
  delete (window as { PushManager?: unknown }).PushManager;
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

function supportPush(existing: { endpoint: string } | null, permission: NotificationPermission = "default") {
  const subscription = {
    endpoint,
    options: { applicationServerKey: null },
    toJSON: () => ({ endpoint, keys: { p256dh: "B".padEnd(87, "a"), auth: "c".repeat(22) } }),
    unsubscribe: vi.fn().mockResolvedValue(true),
  };
  const pushManager = {
    getSubscription: vi.fn().mockResolvedValue(existing ? subscription : null),
    subscribe: vi.fn().mockResolvedValue(subscription),
  };
  const registration = { pushManager };
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { getRegistration: vi.fn().mockResolvedValue(registration), register: vi.fn().mockResolvedValue(registration), ready: Promise.resolve(registration) },
  });
  (window as { PushManager?: unknown }).PushManager = function PushManager() {};
  vi.stubGlobal("Notification", { permission, requestPermission: vi.fn().mockResolvedValue("granted") });
  return { pushManager, subscription };
}

it("shows nothing on a deployment that does not send push", async () => {
  const request = vi.fn().mockResolvedValue(Response.json({ activeDevices: 0, thisDevice: false, publicKey: null }));
  vi.stubGlobal("fetch", request);
  const { container } = render(<PushDeviceSwitch />);
  await waitFor(() => expect(request).toHaveBeenCalledOnce());
  expect(container).toBeEmptyDOMElement();
});

it("tells someone on an iPhone browser tab to add the app to the Home Screen first", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ activeDevices: 0, thisDevice: false, publicKey })));
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)");
  render(<PushDeviceSwitch />);
  expect(await screen.findByText(/add this app to your Home Screen first/)).toBeVisible();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});

it("asks for permission, subscribes with the server key and registers the device", async () => {
  const { pushManager } = supportPush(null);
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ activeDevices: 0, thisDevice: false, publicKey }))
    .mockResolvedValueOnce(Response.json({ subscriptionId: "s1", activeDevices: 1 }));
  vi.stubGlobal("fetch", request);
  render(<PushDeviceSwitch />);
  fireEvent.click(await screen.findByRole("button", { name: "Turn on" }));

  expect(await screen.findByRole("button", { name: "Turn off" })).toBeVisible();
  expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: expect.any(Uint8Array) });
  expect(pushManager.subscribe.mock.calls[0][0].applicationServerKey).toHaveLength(65);
  const [url, init] = request.mock.calls[1];
  expect(url).toBe("/api/v1/push-subscriptions");
  expect(init.method).toBe("POST");
  expect(init.headers["Idempotency-Key"]).toEqual(expect.any(String));
  expect(JSON.parse(init.body)).toMatchObject({ endpoint, keys: { auth: "c".repeat(22) } });
});

it("does not show a device as on when the browser's subscription belongs to someone else", async () => {
  supportPush({ endpoint });
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ activeDevices: 0, thisDevice: false, publicKey })));
  render(<PushDeviceSwitch />);
  expect(await screen.findByRole("button", { name: "Turn on" })).toBeVisible();
});

it("turns the device off on the server before dropping the browser subscription", async () => {
  const { subscription } = supportPush({ endpoint });
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ activeDevices: 1, thisDevice: true, publicKey }))
    .mockResolvedValueOnce(Response.json({ removed: true, activeDevices: 0 }));
  vi.stubGlobal("fetch", request);
  render(<PushDeviceSwitch />);
  fireEvent.click(await screen.findByRole("button", { name: "Turn off" }));
  expect(await screen.findByRole("button", { name: "Turn on" })).toBeVisible();
  expect(request.mock.calls[1][1]).toMatchObject({ method: "DELETE", body: JSON.stringify({ endpoint }) });
  expect(subscription.unsubscribe).toHaveBeenCalledOnce();
});

it("explains a block in the browser settings instead of offering a button that cannot work", async () => {
  supportPush(null, "denied");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ activeDevices: 0, thisDevice: false, publicKey })));
  render(<PushDeviceSwitch locale="es-MX" />);
  expect(await screen.findByText(/bloqueadas para este sitio/)).toBeVisible();
  expect(screen.queryByRole("button")).not.toBeInTheDocument();
});
