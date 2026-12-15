import { describe, expect, it } from "vitest";
import { defaultSettings, type ConversionTypes } from "./settings";
import { normalizePostbackStatus, postbackStatusMode } from "./postback-status";

const conversionTypes = (defaultSettings("conversion_types") as ConversionTypes).items;

describe("normalizePostbackStatus", () => {
  it("maps case-insensitive comma-separated trained values and preserves raw status", () => {
    const result = normalizePostbackStatus(
      "OK-PAID",
      new URLSearchParams("sale_status=paid,ok-paid,confirmed"),
      conversionTypes,
    );

    expect(result).toEqual({ ok: true, status: "sale", statusRaw: "OK-PAID", recognized: true });
  });

  it("maps trained custom statuses to the custom conversion type", () => {
    const result = normalizePostbackStatus(
      "partner-event",
      new URLSearchParams("custom2_status=partner-event"),
      conversionTypes,
    );

    expect(result).toEqual({ ok: true, status: "custom", statusRaw: "partner-event", recognized: true });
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

    expect(result).toEqual({ ok: true, status: "sale", statusRaw: "approved", recognized: true });
  });

  // #1188 P0-1：缺 status / 未训练 status 不再被归一成 approved sale，由路由按 Keitaro 语义忽略并记日志。
  it("marks a missing status as unrecognized (Keitaro: ignore + log)", () => {
    expect(normalizePostbackStatus(undefined, new URLSearchParams(), conversionTypes)).toEqual({
      ok: true,
      status: undefined,
      statusRaw: undefined,
      recognized: false,
    });
  });

  it("marks an untrained/unknown status as unrecognized", () => {
    expect(normalizePostbackStatus("pending", new URLSearchParams(), conversionTypes)).toEqual({
      ok: true,
      status: "pending",
      statusRaw: "pending",
      recognized: false,
    });
  });

  // 存量部署的运行时快照可能早于 rebill 默认类型；内建 Keitaro 状态字典仍视为可识别，
  // 避免把 rebill 续费回传当成「未训练」丢弃（收入口径修复见 #1189）。
  it("treats built-in Keitaro status ids as recognized even when the saved types predate them", () => {
    const withoutRebill = conversionTypes.filter((type) => type.id !== "rebill");
    expect(normalizePostbackStatus("rebill", new URLSearchParams(), withoutRebill)).toEqual({
      ok: true,
      status: "rebill",
      statusRaw: "rebill",
      recognized: true,
    });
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

describe("postbackStatusMode", () => {
  it("defaults to allow and accepts explicit ignore/warn (case/space tolerant)", () => {
    expect(postbackStatusMode(undefined)).toBe("allow");
    expect(postbackStatusMode("")).toBe("allow");
    expect(postbackStatusMode("unexpected")).toBe("allow");
    expect(postbackStatusMode("warn")).toBe("warn");
    expect(postbackStatusMode(" IGNORE ")).toBe("ignore");
    expect(postbackStatusMode(" ALLOW ")).toBe("allow");
  });
});
