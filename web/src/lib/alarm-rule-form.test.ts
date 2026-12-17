// alarm-rule-form.test.ts —— #1547/#1185：告警规则客户端校验必须与后端 /api/admin/alarm-rules 契约一致。
import { describe, expect, it } from "vitest";

import {
  ALARM_SCOPE_ALL,
  alarmRuleTogglePayload,
  alarmScopeFields,
  alarmScopeLabel,
  alarmMetricLabel,
  alarmThresholdText,
  buildAlarmRulePayload,
  formatRoiThresholdPercent,
  validateAlarmRuleDraft,
  type AlarmRuleDraft,
} from "./alarm-rule-form";

const base: AlarmRuleDraft = {
  id: "roi-loss",
  metric: "roi",
  channel: "feishu",
  threshold: "0",
  cooldownMin: "60",
};

describe("validateAlarmRuleDraft", () => {
  it("accepts valid account rules and builds the PUT payload with scope/enabled defaults", () => {
    const out = validateAlarmRuleDraft(base);
    expect(out.ok).toBe(true);
    expect(out.payload).toEqual({
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
      scopeType: "account",
      enabled: true,
    });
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

describe("#1185 D4 F4 scope validation / payload", () => {
  it("campaign scope requires a target id or '*' and emits campaignId (not offerId) in payload", () => {
    const missing = validateAlarmRuleDraft({ ...base, scopeType: "campaign" });
    expect(missing.ok).toBe(false);
    expect(missing.errors.scope).toBeTruthy();

    const specific = validateAlarmRuleDraft({ ...base, scopeType: "campaign", scopeTarget: "7", enabled: false });
    expect(specific.ok).toBe(true);
    expect(specific.payload).toEqual({
      metric: "roi",
      channel: "feishu",
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "7",
      enabled: false,
      roiBelow: 0,
    });
    expect(specific.payload).not.toHaveProperty("offerId");

    const wildcard = validateAlarmRuleDraft({ ...base, scopeType: "campaign", scopeTarget: ALARM_SCOPE_ALL });
    expect(wildcard.ok).toBe(true);
    expect(wildcard.payload).toMatchObject({ scopeType: "campaign", campaignId: "*" });
  });

  it("offer scope emits offerId and supports capHit / conversionDrop", () => {
    const cap = validateAlarmRuleDraft({
      ...base,
      metric: "capHit",
      threshold: "0.9",
      cooldownMin: "30",
      scopeType: "offer",
      scopeTarget: ALARM_SCOPE_ALL,
    });
    expect(cap.ok).toBe(true);
    expect(cap.payload).toEqual({
      metric: "capHit",
      channel: "feishu",
      cooldownMs: 1_800_000,
      scopeType: "offer",
      offerId: "*",
      enabled: true,
      capRatio: 0.9,
    });
    const drop = validateAlarmRuleDraft({
      ...base,
      metric: "conversionDrop",
      threshold: "0.5",
      scopeType: "offer",
      scopeTarget: "9",
    });
    expect(drop.ok).toBe(true);
    expect(drop.payload).toMatchObject({ scopeType: "offer", offerId: "9", conversionDropRate: 0.5 });
  });

  it("rejects campaign-scope capHit (server rejects it too); account/offer capHit still allowed", () => {
    const campaignCap = validateAlarmRuleDraft({
      ...base,
      metric: "capHit",
      threshold: "0.9",
      scopeType: "campaign",
      scopeTarget: "*",
    });
    expect(campaignCap.ok).toBe(false);
    expect(campaignCap.errors.scope).toContain("capHit");
    expect(campaignCap.payload).toBeNull();
    expect(validateAlarmRuleDraft({ ...base, metric: "capHit", threshold: "0.9" }).ok).toBe(true); // legacy account
    expect(
      validateAlarmRuleDraft({ ...base, metric: "capHit", threshold: "0.9", scopeType: "offer", scopeTarget: "1" }).ok,
    ).toBe(true);
  });

  it("rejects malformed scope targets; account scope ignores any target value", () => {
    expect(
      validateAlarmRuleDraft({ ...base, scopeType: "campaign", scopeTarget: "has space" }).errors.scope,
    ).toBeTruthy();
    expect(
      validateAlarmRuleDraft({ ...base, scopeType: "offer", scopeTarget: "x".repeat(65) }).errors.scope,
    ).toBeTruthy();
    expect(validateAlarmRuleDraft({ ...base, scopeType: "offer", scopeTarget: "a/b" }).errors.scope).toBeTruthy();
    const account = validateAlarmRuleDraft({ ...base, scopeType: "account", scopeTarget: "ignored" });
    expect(account.ok).toBe(true);
    expect(account.payload).not.toHaveProperty("campaignId");
    expect(account.payload).not.toHaveProperty("offerId");
  });

  it("buildAlarmRulePayload stays aligned with validateAlarmRuleDraft", () => {
    const draft: AlarmRuleDraft = {
      ...base,
      scopeType: "campaign",
      scopeTarget: "42",
      enabled: false,
    };
    expect(buildAlarmRulePayload(draft)).toEqual(validateAlarmRuleDraft(draft).payload);
  });
});

describe("#1185 D4 F4 scope display / toggle / ROI unit", () => {
  it("alarmScopeFields defaults legacy/unknown scope to account", () => {
    expect(alarmScopeFields({})).toEqual({ scopeType: "account", scopeTarget: "" });
    expect(alarmScopeFields({ scopeType: "flow" })).toEqual({ scopeType: "account", scopeTarget: "" });
    expect(alarmScopeFields({ scopeType: "campaign", campaignId: "7" })).toEqual({
      scopeType: "campaign",
      scopeTarget: "7",
    });
    expect(alarmScopeFields({ scopeType: "campaign" })).toEqual({ scopeType: "campaign", scopeTarget: "*" });
    expect(alarmScopeFields({ scopeType: "offer", offerId: "9" })).toEqual({ scopeType: "offer", scopeTarget: "9" });
  });

  it("alarmScopeLabel renders account/campaign/offer + wildcard label", () => {
    expect(alarmScopeLabel(undefined, {})).toBe("Account");
    expect(alarmScopeLabel(undefined, { scopeType: "campaign", campaignId: "7" })).toBe("Campaign: 7");
    expect(alarmScopeLabel(undefined, { scopeType: "campaign", campaignId: "*" })).toBe("Campaign: All");
    expect(alarmScopeLabel(undefined, { scopeType: "offer", offerId: "9" })).toBe("Offer: 9");
    const zhT = (key: string, fallback: string) =>
      ({
        "settings.alarms.scope.account": "账户",
        "settings.alarms.scope.campaign": "广告活动",
        "settings.alarms.scope.offer": "Offer",
        "settings.alarms.scopeAllShort": "全部",
      })[key] ?? fallback;
    expect(alarmScopeLabel(zhT, { scopeType: "campaign", campaignId: "*" })).toBe("广告活动: 全部");
  });

  it("alarmRuleTogglePayload preserves thresholds + scope and only flips enabled", () => {
    const dto = {
      metric: "roi" as const,
      channel: "feishu" as const,
      roiBelow: -0.25,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "7",
    };
    expect(alarmRuleTogglePayload(dto, true)).toEqual({
      metric: "roi",
      channel: "feishu",
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "7",
      enabled: true,
      roiBelow: -0.25,
    });
    const accountCap = {
      metric: "capHit" as const,
      channel: "console" as const,
      capRatio: 0.95,
      cooldownMs: 1_800_000,
    };
    expect(alarmRuleTogglePayload(accountCap, false)).toEqual({
      metric: "capHit",
      channel: "console",
      cooldownMs: 1_800_000,
      scopeType: "account",
      enabled: false,
      capRatio: 0.95,
    });
    const offerDrop = {
      metric: "conversionDrop" as const,
      channel: "feishu" as const,
      conversionDropRate: 0.5,
      cooldownMs: 3_600_000,
      scopeType: "offer",
      offerId: "*",
    };
    expect(alarmRuleTogglePayload(offerDrop, true)).toMatchObject({
      scopeType: "offer",
      offerId: "*",
      conversionDropRate: 0.5,
      enabled: true,
    });
  });

  it("formatRoiThresholdPercent converts ratio to % (roiBelow is a ratio, not a percentage)", () => {
    expect(formatRoiThresholdPercent(0)).toBe(0);
    expect(formatRoiThresholdPercent(-0.35)).toBe(-35);
    expect(formatRoiThresholdPercent(0.5)).toBe(50);
    expect(formatRoiThresholdPercent(-0.001)).toBe(0);
    expect(Object.is(formatRoiThresholdPercent(-0.001), -0)).toBe(false);
  });

  it("alarmMetricLabel / alarmThresholdText show ROI ratio as % (fixes old ratio-shown-as-% mislabel)", () => {
    expect(alarmMetricLabel(undefined, "roi")).toContain("ratio");
    expect(alarmMetricLabel(undefined, "roi")).not.toContain("threshold (%)");
    expect(alarmThresholdText(undefined, { metric: "roi", roiBelow: 0 })).toBe("< 0%");
    expect(alarmThresholdText(undefined, { metric: "roi", roiBelow: -0.35 })).toBe("< -35%");
    expect(alarmThresholdText(undefined, { metric: "roi", roiBelow: 0.5 })).toBe("< 50%");
    expect(alarmThresholdText(undefined, { metric: "conversionDrop", conversionDropRate: 0.5 })).toBe("drop ≥ 50%");
    expect(alarmThresholdText(undefined, { metric: "capHit", capRatio: 0.9 })).toBe("usage ≥ 90%");
    // 注入翻译器时走语义 key（百分比换算仍由代码计算，不交给翻译文本）。
    const t = (key: string, fallback: string, values?: Record<string, unknown>) => {
      const template = key === "settings.alarms.thresholdRoi" ? "< {{value}}% (zh)" : fallback;
      return String(template ?? "").replace("{{value}}", String(values?.value ?? ""));
    };
    expect(alarmThresholdText(t, { metric: "roi", roiBelow: -0.2 })).toBe("< -20% (zh)");
  });
});
