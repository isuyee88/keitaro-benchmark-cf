// alarm-rule-form.test.ts —— #1547：告警规则客户端校验必须与后端 /api/admin/alarm-rules 契约一致。
import { describe, expect, it } from "vitest";

import { validateAlarmRuleDraft } from "./alarm-rule-form";

const base = { id: "roi-loss", metric: "roi" as const, channel: "feishu" as const, threshold: "0", cooldownMin: "60" };

describe("validateAlarmRuleDraft", () => {
  it("accepts valid rules and builds the PUT payload", () => {
    const out = validateAlarmRuleDraft(base);
    expect(out.ok).toBe(true);
    expect(out.payload).toEqual({ metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 });
  });

  it("enforces the server range for each metric", () => {
    expect(validateAlarmRuleDraft({ ...base, threshold: "-1000" }).ok).toBe(true);
    expect(validateAlarmRuleDraft({ ...base, threshold: "10000" }).ok).toBe(true);
    expect(validateAlarmRuleDraft({ ...base, threshold: "10001" }).errors.threshold).toContain(
      "between -1000 and 10000",
    );
    expect(validateAlarmRuleDraft({ ...base, metric: "conversionDrop", threshold: "0.05" }).ok).toBe(true);
    expect(validateAlarmRuleDraft({ ...base, metric: "conversionDrop", threshold: "1" }).ok).toBe(true);
    expect(validateAlarmRuleDraft({ ...base, metric: "conversionDrop", threshold: "0.04" }).errors.threshold).toContain(
      "0.05",
    );
    expect(validateAlarmRuleDraft({ ...base, metric: "capHit", threshold: "0.1" }).ok).toBe(true);
    expect(validateAlarmRuleDraft({ ...base, metric: "capHit", threshold: "1" }).ok).toBe(true);
    expect(validateAlarmRuleDraft({ ...base, metric: "capHit", threshold: "0.09" }).errors.threshold).toContain("0.1");
  });

  it("rejects missing or non-numeric thresholds instead of silently saving", () => {
    expect(validateAlarmRuleDraft({ ...base, threshold: "" }).errors.threshold).toBeTruthy();
    expect(validateAlarmRuleDraft({ ...base, threshold: "abc" }).errors.threshold).toBeTruthy();
    expect(validateAlarmRuleDraft({ ...base, metric: "conversionDrop", threshold: "" }).ok).toBe(false);
  });

  it("enforces cooldown minutes within the server 60s..7d range", () => {
    expect(validateAlarmRuleDraft({ ...base, cooldownMin: "1" }).ok).toBe(true);
    expect(validateAlarmRuleDraft({ ...base, cooldownMin: "10080" }).ok).toBe(true);
    expect(validateAlarmRuleDraft({ ...base, cooldownMin: "0" }).errors.cooldown).toContain("1");
    expect(validateAlarmRuleDraft({ ...base, cooldownMin: "10081" }).errors.cooldown).toContain("10080");
    expect(validateAlarmRuleDraft({ ...base, cooldownMin: "1.5" }).errors.cooldown).toBeTruthy();
    expect(validateAlarmRuleDraft({ ...base, cooldownMin: "" }).errors.cooldown).toBeTruthy();
  });

  it("enforces the server rule id pattern", () => {
    expect(validateAlarmRuleDraft({ ...base, id: "roi:loss_1-a" }).ok).toBe(true);
    expect(validateAlarmRuleDraft({ ...base, id: "" }).errors.id).toBeTruthy();
    expect(validateAlarmRuleDraft({ ...base, id: "has space" }).errors.id).toBeTruthy();
    expect(validateAlarmRuleDraft({ ...base, id: "x".repeat(65) }).errors.id).toBeTruthy();
  });
});
