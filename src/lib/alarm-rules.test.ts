import { describe, expect, it } from "vitest";
import {
  ALARM_ACCOUNT_SCOPE_ID,
  ALARM_WILDCARD,
  alarmCooldownKey,
  alarmScopeOf,
  alarmTargetFor,
  alarmTargetLabel,
  evaluateAlarmRule,
  evaluateAlarmRules,
  staticAlarmTargets,
  type AlarmMetricsView,
  type AlarmRule,
} from "./alarm-rules";

const noState = { lastFiredAt: 0 };

describe("alarm-rules 评估引擎（Q3 #953 指标告警核心）", () => {
  it("ROI 低于阈值触发（亏损）", () => {
    const rule: AlarmRule = { id: "r1", metric: "roi", channel: "console", roiBelow: 0, cooldownMs: 3600_000 };
    const view: AlarmMetricsView = { roi: -0.35, conversions: null, capUsed: null, capLimit: null };
    const hit = evaluateAlarmRule(rule, view, noState, 1_700_000_000_000);
    expect(hit?.ruleId).toBe("r1");
    expect(hit?.message).toContain("亏损");
  });

  it("ROI 达标不触发", () => {
    const rule: AlarmRule = { id: "r1", metric: "roi", channel: "console", roiBelow: 0, cooldownMs: 3600_000 };
    const view: AlarmMetricsView = { roi: 0.8, conversions: null, capUsed: null, capLimit: null };
    expect(evaluateAlarmRule(rule, view, noState, 1_700_000_000_000)).toBeNull();
  });

  it("转化骤降触发（当前 < 前值·(1-rate)）", () => {
    const rule: AlarmRule = {
      id: "r2",
      metric: "conversionDrop",
      channel: "feishu",
      conversionDropRate: 0.5,
      cooldownMs: 3600_000,
    };
    const view: AlarmMetricsView = {
      roi: null,
      conversions: { current: 20, previous: 100 },
      capUsed: null,
      capLimit: null,
    };
    const hit = evaluateAlarmRule(rule, view, noState, 1_700_000_000_000);
    expect(hit?.ruleId).toBe("r2");
    expect(hit?.message).toMatch(/骤降.*80%/);
  });

  it("转化未骤降不触发", () => {
    const rule: AlarmRule = {
      id: "r2",
      metric: "conversionDrop",
      channel: "feishu",
      conversionDropRate: 0.5,
      cooldownMs: 3600_000,
    };
    const view: AlarmMetricsView = {
      roi: null,
      conversions: { current: 90, previous: 100 },
      capUsed: null,
      capLimit: null,
    };
    expect(evaluateAlarmRule(rule, view, noState, 1_700_000_000_000)).toBeNull();
  });

  it("容量触顶触发（capUsed/capLimit ≥ ratio）", () => {
    const rule: AlarmRule = { id: "r3", metric: "capHit", channel: "feishu", capRatio: 0.9, cooldownMs: 3600_000 };
    const view: AlarmMetricsView = { roi: null, conversions: null, capUsed: 190, capLimit: 200 };
    const hit = evaluateAlarmRule(rule, view, noState, 1_700_000_000_000);
    expect(hit?.ruleId).toBe("r3");
    expect(hit?.message).toContain("触顶");
  });

  it("冷却期内不重复告警", () => {
    const rule: AlarmRule = { id: "r1", metric: "roi", channel: "console", roiBelow: 0, cooldownMs: 3600_000 };
    const view: AlarmMetricsView = { roi: -1, conversions: null, capUsed: null, capLimit: null };
    const t0 = 1_700_000_000_000;
    expect(evaluateAlarmRule(rule, view, noState, t0)).not.toBeNull();
    // 冷却期（5 分钟内）
    expect(evaluateAlarmRule(rule, view, { lastFiredAt: t0 }, t0 + 300_000)).toBeNull();
    // 超过冷却后可再次触发
    expect(evaluateAlarmRule(rule, view, { lastFiredAt: t0 }, t0 + 3600_000 + 1)).not.toBeNull();
  });

  it("批量评估：单条异常不阻断其它，返回触发列表", () => {
    const rules: AlarmRule[] = [
      { id: "a", metric: "roi", channel: "console", roiBelow: 0, cooldownMs: 0 },
      { id: "b", metric: "capHit", channel: "feishu", capRatio: 1, cooldownMs: 0 },
    ];
    const view: AlarmMetricsView = { roi: -2, conversions: null, capUsed: 10, capLimit: 10 };
    const fired = evaluateAlarmRules(rules, view, {}, 1_700_000_000_000);
    expect(fired.map((f) => f.ruleId).sort()).toEqual(["a", "b"]);
  });
});

describe("告警作用域与冷却键（#1185 D4 F4）", () => {
  it("缺省/account 作用域归一化为 account + scopeId='account'", () => {
    expect(alarmScopeOf({})).toEqual({ scopeType: "account", scopeId: ALARM_ACCOUNT_SCOPE_ID });
    expect(alarmScopeOf({ scopeType: "account" })).toEqual({ scopeType: "account", scopeId: "account" });
    // 未知/被篡改的值按 account 处理（防御性，不扩散到其它作用域）。
    expect(alarmScopeOf({ scopeType: "flow" as never })).toEqual({ scopeType: "account", scopeId: "account" });
  });

  it("campaign/offer 作用域取对应目标 id；缺失目标按通配 '*' 处理", () => {
    expect(alarmScopeOf({ scopeType: "campaign", campaignId: "42" })).toEqual({
      scopeType: "campaign",
      scopeId: "42",
    });
    expect(alarmScopeOf({ scopeType: "campaign", campaignId: ALARM_WILDCARD })).toEqual({
      scopeType: "campaign",
      scopeId: "*",
    });
    expect(alarmScopeOf({ scopeType: "offer", offerId: "7" })).toEqual({ scopeType: "offer", scopeId: "7" });
    expect(alarmScopeOf({ scopeType: "offer" })).toEqual({ scopeType: "offer", scopeId: "*" });
    // 跨作用域字段不串用：campaign 规则忽略 offerId。
    expect(alarmScopeOf({ scopeType: "campaign", campaignId: "42", offerId: "7" }).scopeId).toBe("42");
    expect(alarmScopeOf({ scopeType: "offer", offerId: "7", campaignId: "42" }).scopeId).toBe("7");
  });

  it("静态目标：account/具体目标为单目标；通配 '*' 返回 null（需运行时展开）", () => {
    expect(staticAlarmTargets({ id: "r", metric: "roi", channel: "feishu", cooldownMs: 1 })).toEqual([
      alarmTargetFor("account", "account"),
    ]);
    expect(
      staticAlarmTargets({
        id: "r",
        metric: "roi",
        channel: "feishu",
        cooldownMs: 1,
        scopeType: "campaign",
        campaignId: "42",
      }),
    ).toEqual([{ scopeType: "campaign", scopeId: "42", label: "Campaign 42" }]);
    expect(
      staticAlarmTargets({
        id: "r",
        metric: "roi",
        channel: "feishu",
        cooldownMs: 1,
        scopeType: "campaign",
        campaignId: "*",
      }),
    ).toBeNull();
    expect(
      staticAlarmTargets({
        id: "r",
        metric: "capHit",
        channel: "feishu",
        cooldownMs: 1,
        scopeType: "offer",
        offerId: "*",
      }),
    ).toBeNull();
  });

  it("冷却键为 ruleId:scopeType:scopeId，每个目标独立", () => {
    const campaign1 = alarmTargetFor("campaign", "1");
    const campaign2 = alarmTargetFor("campaign", "2");
    expect(alarmCooldownKey("wild-roi", campaign1)).toBe("wild-roi:campaign:1");
    expect(alarmCooldownKey("wild-roi", campaign2)).toBe("wild-roi:campaign:2");
    expect(alarmCooldownKey("wild-roi", campaign1)).not.toBe(alarmCooldownKey("wild-roi", campaign2));
    expect(alarmCooldownKey("acct-roi", alarmTargetFor("account", "account"))).toBe("acct-roi:account:account");
    expect(alarmCooldownKey("cap", alarmTargetFor("offer", "7"))).toBe("cap:offer:7");
    expect(alarmTargetLabel("campaign", "42")).toBe("Campaign 42");
    expect(alarmTargetLabel("offer", "7")).toBe("Offer 7");
    expect(alarmTargetLabel("account", "account")).toBe("Account");
  });
});
