import { describe, expect, it } from "vitest";
import { utcOffsetLabel, utcOffsetMinutes } from "./display-timezone";

const NOW = Date.parse("2026-12-06T12:00:00.000Z"); // UTC+8 = 20:00 CST

describe("display-timezone utcOffset (#947 Settings 偏移显示)", () => {
  it("Asia/Shanghai → UTC+8", () => {
    expect(utcOffsetMinutes("Asia/Shanghai", NOW)).toBe(480);
    expect(utcOffsetLabel("Asia/Shanghai", NOW)).toBe("UTC+8");
  });

  it("America/New_York 12月 → UTC-5", () => {
    expect(utcOffsetLabel("America/New_York", NOW)).toBe("UTC-5");
  });

  it("半小时偏移区（Asia/Kolkata）→ UTC+5:30", () => {
    expect(utcOffsetLabel("Asia/Kolkata", NOW)).toBe("UTC+5:30");
  });

  it("非法区名 → null", () => {
    expect(utcOffsetMinutes("Mars/Olympus", NOW)).toBeNull();
    expect(utcOffsetLabel("Mars/Olympus", NOW)).toBeNull();
  });
});
