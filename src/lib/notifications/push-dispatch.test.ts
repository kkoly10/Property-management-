import { expect, it } from "vitest";
import { chooseTargets, pushMessageFor } from "./push-dispatch";

const device = (origin: string, id: string) => ({
  subscriptionId: id, userId: "u", endpoint: "https://fcm.googleapis.com/fcm/send/x", p256dh: "p", auth: "a", origin,
});

it("turns a rendered email into a short lock-screen alert that opens the email's own link", () => {
  const message = pushMessageFor({
    subject: "Your repair request was updated",
    body: "",
    preheader: undefined,
    paragraphs: ["Morgan L.   is on the way and will be there   this afternoon. ".repeat(6)],
    ctaUrl: "https://harbor.crecyliving.com/maintenance/abc",
  } as never, { notificationJobId: "job-1", templateCode: "maintenance_request_update" });
  expect(message.title).toBe("Your repair request was updated");
  expect(message.body.length).toBeLessThanOrEqual(140);
  expect(message.body).not.toMatch(/\s{2}/);
  expect(message.body.endsWith("…")).toBe(true);
  expect(message.url).toBe("https://harbor.crecyliving.com/maintenance/abc");
  expect(message.tag).toBe("maintenance_request_update:job-1");
});

it("never hands the device a link that is not a web address", () => {
  const message = pushMessageFor({ subject: "Hi", body: "", ctaUrl: "javascript:alert(1)" } as never,
    { notificationJobId: "job-2", templateCode: "announcement_published" });
  expect(message.url).toBeNull();
});

it("prefers devices on the link's own site, so the tap stays in the installed app", () => {
  const living = device("https://harbor.crecyliving.com", "1");
  const os = device("https://app.crecyos.com", "2");
  expect(chooseTargets([living, os], "https://harbor.crecyliving.com/payments")).toEqual([living]);
  expect(chooseTargets([os], "https://harbor.crecyliving.com/payments")).toEqual([os]);
  expect(chooseTargets([living, os], null)).toEqual([living, os]);
});
