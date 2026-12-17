import { describe, expect, it } from "vitest";
import { deviceVisitWindow, formatWorkOrderVisitTime } from "./work-order-visits";

describe("work-order visit times", () => {
  it("shows the recorded instant in the property zone in winter and summer", () => {
    expect(formatWorkOrderVisitTime("2026-01-15T14:20:00Z", "America/New_York")).toMatch(/9:20\s*AM EST$/);
    expect(formatWorkOrderVisitTime("2026-07-15T14:20:00Z", "America/New_York")).toMatch(/10:20\s*AM EDT$/);
    expect(formatWorkOrderVisitTime("2026-07-15T14:20:00Z", "America/Phoenix")).toMatch(/7:20\s*AM MST$/);
  });

  it("uses an explicit UTC fallback when older data has no supported property zone", () => {
    expect(formatWorkOrderVisitTime("2026-07-15T14:20:00Z")).toMatch(/2:20\s*PM UTC$/);
    expect(formatWorkOrderVisitTime("2026-07-15T14:20:00Z", "invalid-zone")).toMatch(/2:20\s*PM UTC$/);
  });

  it("localizes presentation without changing the property zone or UTC fallback", () => {
    expect(formatWorkOrderVisitTime("2026-07-15T14:20:00Z", "America/New_York", "es-MX")).toMatch(/10:20/);
    expect(formatWorkOrderVisitTime("2026-07-15T14:20:00Z", "invalid-zone", "es-MX")).toMatch(/(?:14:20|2:20\s*p\.\s*m\.).*UTC/);
    expect(formatWorkOrderVisitTime("invalid", "America/New_York", "es-MX")).toBe("Hora no disponible");
  });

  it("serializes valid intervals as exact instants and rejects invalid or reversed times", () => {
    expect(deviceVisitWindow("2026-07-15T09:20-07:00", "2026-07-15T10:20-07:00")).toEqual({
      scheduledStart: "2026-07-15T16:20:00.000Z", scheduledEnd: "2026-07-15T17:20:00.000Z",
    });
    expect(deviceVisitWindow("", "2026-07-15T10:20-07:00")).toBeNull();
    expect(deviceVisitWindow("2026-07-15T09:20-07:00", "2026-07-15T09:00-07:00")).toBeNull();
  });
});
