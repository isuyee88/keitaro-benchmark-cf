import { describe, expect, it } from "vitest";
import { evaluateAlarmRule, evaluateAlarmRules, type AlarmMetricsView, type AlarmRule } from "./alarm-rules";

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
