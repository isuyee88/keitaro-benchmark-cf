import { describe, expect, it } from "vitest";
import { defaultSettings, type ConversionTypes } from "./settings";
import { normalizePostbackStatus } from "./postback-status";

const conversionTypes = (defaultSettings("conversion_types") as ConversionTypes).items;

describe("normalizePostbackStatus", () => {
  it("maps case-insensitive comma-separated trained values and preserves raw status", () => {
    const result = normalizePostbackStatus(
      "OK-PAID",
      new URLSearchParams("sale_status=paid,ok-paid,confirmed"),
      conversionTypes,
    );

    expect(result).toEqual({ ok: true, status: "sale", statusRaw: "OK-PAID" });
  });

  it("maps trained custom statuses to the custom conversion type", () => {
    const result = normalizePostbackStatus(
      "partner-event",
      new URLSearchParams("custom2_status=partner-event"),
      conversionTypes,
    );

    expect(result).toEqual({ ok: true, status: "custom", statusRaw: "partner-event" });
  });

  it("rejects a value trained into more than one conversion type", () => {
    const result = normalizePostbackStatus(
      "pending",
      new URLSearchParams("sale_status=pending&lead_status=pending"),
      conversionTypes,
    );

    expect(result).toMatchObject({ ok: false });
  });

  it("falls back to configured conversion type values when no training matches", () => {
    const result = normalizePostbackStatus("approved", new URLSearchParams(), conversionTypes);

    expect(result).toEqual({ ok: true, status: "sale", statusRaw: "approved" });
  });

  it("rejects oversized or unknown training parameter names", () => {
    expect(
      normalizePostbackStatus("partner", new URLSearchParams(`other_status=${"x".repeat(100)}`), conversionTypes),
    ).toMatchObject({ ok: false });
    expect(
      normalizePostbackStatus("partner", new URLSearchParams(`sale_status=${"x".repeat(1100)}`), conversionTypes),
    ).toMatchObject({ ok: false });
  });

  it("rejects non-string partner status values at the input boundary", () => {
    expect(normalizePostbackStatus(7 as unknown as string, new URLSearchParams(), conversionTypes)).toMatchObject({
      ok: false,
      error: "invalid_training",
    });
  });
});
