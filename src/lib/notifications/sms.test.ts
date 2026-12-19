import { afterEach, expect, it, vi } from "vitest";
import { getSmsRelayConfig, smsBodyFor, verificationSmsBody } from "./sms";
import { normalizeMobileNumber } from "@/lib/validation/phone";

afterEach(() => vi.unstubAllEnvs());

it("writes a branded text with the link and how to stop, within two segments", () => {
  const body = smsBodyFor({ subject: "Your repair request was updated", ctaUrl: "https://harbor.crecyliving.com/maintenance/abc" }, "en-US");
  expect(body).toBe("Crecy: Your repair request was updated. https://harbor.crecyliving.com/maintenance/abc Reply STOP to opt out.");
  const long = smsBodyFor({ subject: "A ".repeat(400), ctaUrl: undefined }, "es-MX");
  expect(long.length).toBeLessThanOrEqual(300);
  expect(long.endsWith("Responde STOP para dejar de recibirlos.")).toBe(true);
  expect(smsBodyFor({ subject: "Hi", ctaUrl: "javascript:alert(1)" }, "en-US")).not.toContain("javascript");
  expect(verificationSmsBody("012345", "es-MX")).toContain("012345");
});

it("uses a relay only over https, or plain http on this same machine", () => {
  vi.stubEnv("CRECY_SMS_RELAY_SECRET", "a-long-enough-relay-secret");
  vi.stubEnv("CRECY_SMS_RELAY_URL", "https://relay.example/sms");
  expect(getSmsRelayConfig()?.url).toBe("https://relay.example/sms");
  vi.stubEnv("CRECY_SMS_RELAY_URL", "http://127.0.0.1:3198/sms");
  expect(getSmsRelayConfig()).not.toBeNull();
  vi.stubEnv("CRECY_SMS_RELAY_URL", "http://relay.example/sms");
  expect(getSmsRelayConfig()).toBeNull();
  vi.stubEnv("CRECY_SMS_RELAY_URL", "https://relay.example/sms");
  vi.stubEnv("CRECY_SMS_RELAY_SECRET", "short");
  expect(getSmsRelayConfig()).toBeNull();
});

it("accepts what people type for US, Canadian and Mexican mobiles and nothing else", () => {
  expect(normalizeMobileNumber("(512) 555-0142")).toBe("+15125550142");
  expect(normalizeMobileNumber("1 604 555 0199")).toBe("+16045550199");
  expect(normalizeMobileNumber("+52 55 1234 5678")).toBe("+525512345678");
  expect(normalizeMobileNumber("+44 20 7946 0018")).toBeNull();
  expect(normalizeMobileNumber("555-0142")).toBeNull();
  expect(normalizeMobileNumber("(012) 555-0142")).toBeNull();
});

it("puts the place first in an urgent repair page", async () => {
  const { renderNotification } = await import("./templates");
  const rendered = renderNotification({ templateCode: "urgent_repair_page", locale: "en-US",
    payload: { requestId: "33333333-3333-4333-8333-333333333333", title: "Water through the ceiling", propertyName: "Harbor Court", unitCode: "101", priorityRequested: "emergency", stage: "paged" } });
  expect(rendered?.subject).toMatch(/^Urgent repair at Harbor Court.*101.*: Water through the ceiling$/);
  const escalated = renderNotification({ templateCode: "urgent_repair_page", locale: "es-MX", payload: { title: "Fuga", stage: "escalated" } });
  expect(escalated?.subject).toContain("Reparación urgente");
});
