import { describe, expect, it, vi } from "vitest";
import { runAlarmEvaluation, type AlarmRuntime } from "./alarm-cron";
import { alarmTargetFor, type AlarmRule, type AlarmTarget } from "./alarm-rules";

const T0 = Date.parse("2026-12-06T08:00:00.000Z");

function makeRuntime(
  overrides: Partial<AlarmRuntime> & { rules?: AlarmRule[]; cooldowns?: Record<string, number> } = {},
) {
  const cooldowns: Record<string, number> = overrides.cooldowns ?? {};
  const calls: string[] = [];
  const targetsSeen: Array<{ ruleId: string; target: AlarmTarget }> = [];
  const cooldownKey = (id: string, target: AlarmTarget): string => `${id}:${target.scopeType}:${target.scopeId}`;
  const runtime: AlarmRuntime = {
    listRules: async () => overrides.rules ?? [],
    loadMetrics: overrides.loadMetrics ?? (async () => null),
    readCooldown: async (id, target) => {
      targetsSeen.push({ ruleId: id, target });
      return cooldowns[cooldownKey(id, target)] ?? 0;
    },
    saveCooldown: async (id, target) => {
      calls.push(`cooldown:${cooldownKey(id, target)}`);
      cooldowns[cooldownKey(id, target)] = T0;
    },
    send: overrides.send ?? (async () => true),
    ...overrides,
  };
  return { runtime, calls, cooldowns, targetsSeen };
}

describe("runAlarmEvaluation（#953 定时评估编排）", () => {
  it("无规则 → 不发送，返回空", async () => {
    const { runtime, cooldowns } = makeRuntime();
    const send = vi.fn(async () => true);
    runtime.send = send;
    expect(await runAlarmEvaluation(runtime, T0)).toEqual([]);
    expect(send).not.toHaveBeenCalled();
    expect(Object.keys(cooldowns)).toEqual([]);
  });

  it("ROI 规则命中 → 记录冷却 + 发送卡片", async () => {
    const rules: AlarmRule[] = [{ id: "r1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }];
    const { runtime, calls, cooldowns } = makeRuntime();
    runtime.listRules = async () => rules;
    runtime.loadMetrics = async () => ({ roi: -0.5, conversions: null, capUsed: null, capLimit: null });
    const send = vi.fn(async () => true);
    runtime.send = send;
    const fired = await runAlarmEvaluation(runtime, T0);
    expect(fired.map((f) => f.ruleId)).toEqual(["r1"]);
    // 账户规则冷却键：ruleId:account:account；AlarmFire 带 account target。
    expect(calls).toContain("cooldown:r1:account:account");
    expect(cooldowns["r1:account:account"]).toBe(T0);
    expect(fired[0]).toMatchObject({ scopeType: "account", scopeId: "account", targetLabel: "Account" });
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("冷却期内不重复触发、不发送", async () => {
    const rules: AlarmRule[] = [{ id: "r1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }];
    const { runtime, calls } = makeRuntime({ cooldowns: { "r1:account:account": T0 - 60_000 } });
    runtime.listRules = async () => rules;
    runtime.loadMetrics = async () => ({ roi: -0.5, conversions: null, capUsed: null, capLimit: null });
    const fired = await runAlarmEvaluation(runtime, T0);
    expect(fired).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("指标不可用（null）→ 跳过该规则且不发送", async () => {
    const rules: AlarmRule[] = [{ id: "r1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 0 }];
    const { runtime } = makeRuntime();
    runtime.listRules = async () => rules;
    runtime.loadMetrics = async () => null;
    const send = vi.fn(async () => true);
    runtime.send = send;
    expect(await runAlarmEvaluation(runtime, T0)).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("飞书投递失败 → 不写入 cooldown 且触发 onDeliveryFailed，返回空", async () => {
    const rules: AlarmRule[] = [{ id: "r1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }];
    const onDeliveryFailed = vi.fn(async () => {});
    const { runtime, calls, cooldowns } = makeRuntime({
      send: async () => false,
      onDeliveryFailed,
    });
    runtime.listRules = async () => rules;
    runtime.loadMetrics = async () => ({ roi: -0.5, conversions: null, capUsed: null, capLimit: null });
    const fired = await runAlarmEvaluation(runtime, T0);
    expect(fired).toEqual([]);
    expect(calls).toEqual([]);
    expect(cooldowns["r1:account:account"]).toBeUndefined();
    expect(onDeliveryFailed).toHaveBeenCalledTimes(1);
  });
});

describe("runAlarmEvaluation 作用域化（#1185 D4 F4）", () => {
  const campaign42 = alarmTargetFor("campaign", "42");

  it("campaign 规则：loadMetrics/readCooldown 收到具体目标，fire 带 scope/targetLabel，冷却键按目标隔离", async () => {
    const rule: AlarmRule = {
      id: "camp-roi",
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "42",
    };
    const { runtime, calls, cooldowns, targetsSeen } = makeRuntime({ rules: [rule] });
    runtime.loadMetrics = async (_rule, target) => {
      expect(target).toEqual(campaign42);
      return { roi: -0.5, conversions: null, capUsed: null, capLimit: null };
    };
    const fired = await runAlarmEvaluation(runtime, T0);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({
      ruleId: "camp-roi",
      scopeType: "campaign",
      scopeId: "42",
      targetLabel: "Campaign 42",
    });
    expect(targetsSeen[0]).toEqual({ ruleId: "camp-roi", target: campaign42 });
    expect(calls).toEqual(["cooldown:camp-roi:campaign:42"]);
    expect(cooldowns["camp-roi:campaign:42"]).toBe(T0);
    expect(cooldowns["camp-roi"]).toBeUndefined();
  });

  it("通配规则按目标独立冷却：目标 1 在冷却期内不抑制目标 2 触发", async () => {
    const rule: AlarmRule = {
      id: "wild-roi",
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 10 * 3_600_000,
      scopeType: "campaign",
      campaignId: "*",
    };
    const { runtime, calls, cooldowns } = makeRuntime({
      rules: [rule],
      cooldowns: { "wild-roi:campaign:1": T0 - 60_000 }, // 目标 1 刚触发过
    });
    runtime.resolveTargets = async () => [alarmTargetFor("campaign", "1"), alarmTargetFor("campaign", "2")];
    runtime.loadMetrics = async () => ({ roi: -0.5, conversions: null, capUsed: null, capLimit: null });
    const fired = await runAlarmEvaluation(runtime, T0);
    // 若冷却按 ruleId 单键存储，目标 1 的冷却会把目标 2 一起抑制 → 这里必须只有目标 2 触发。
    expect(fired.map((f) => f.scopeId)).toEqual(["2"]);
    expect(fired[0]).toMatchObject({ targetLabel: "Campaign 2" });
    expect(calls).toEqual(["cooldown:wild-roi:campaign:2"]);
    expect(cooldowns["wild-roi:campaign:1"]).toBe(T0 - 60_000); // 目标 1 原有冷却保持不变
    expect(cooldowns["wild-roi:account:account"]).toBeUndefined();
  });

  it("通配规则无 resolveTargets 实现时跳过（不把 '*' 当真实目标评估）", async () => {
    const rule: AlarmRule = {
      id: "wild-roi",
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "*",
    };
    const loadMetrics = vi.fn(async () => ({ roi: -0.5, conversions: null, capUsed: null, capLimit: null }));
    const { runtime } = makeRuntime({ rules: [rule] });
    runtime.loadMetrics = loadMetrics;
    expect(await runAlarmEvaluation(runtime, T0)).toEqual([]);
    expect(loadMetrics).not.toHaveBeenCalled();
  });

  it("单目标取数/评估失败不阻断其它目标", async () => {
    const rule: AlarmRule = {
      id: "wild-roi",
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "*",
    };
    const { runtime } = makeRuntime({ rules: [rule] });
    runtime.resolveTargets = async () => [
      alarmTargetFor("campaign", "1"),
      alarmTargetFor("campaign", "2"),
      alarmTargetFor("campaign", "3"),
    ];
    runtime.loadMetrics = async (_rule, target) => {
      if (target.scopeId === "2") throw new Error("AE temporarily unavailable");
      return { roi: -0.5, conversions: null, capUsed: null, capLimit: null };
    };
    const fired = await runAlarmEvaluation(runtime, T0);
    expect(fired.map((f) => f.scopeId)).toEqual(["1", "3"]);
  });

  it("通配目标展开失败不阻断其它规则", async () => {
    const rules: AlarmRule[] = [
      {
        id: "bad-wild",
        metric: "roi",
        channel: "feishu",
        roiBelow: 0,
        cooldownMs: 3_600_000,
        scopeType: "offer",
        offerId: "*",
      },
      { id: "acct-roi", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 },
    ];
    const { runtime } = makeRuntime({ rules });
    runtime.resolveTargets = async (rule) => {
      if (rule.id === "bad-wild") throw new Error("db down");
      return [alarmTargetFor("account", "account")];
    };
    runtime.loadMetrics = async () => ({ roi: -0.5, conversions: null, capUsed: null, capLimit: null });
    const fired = await runAlarmEvaluation(runtime, T0);
    expect(fired.map((f) => f.ruleId)).toEqual(["acct-roi"]);
  });
});
