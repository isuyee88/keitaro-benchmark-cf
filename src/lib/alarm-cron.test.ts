import { describe, expect, it, vi } from "vitest";
import { runAlarmEvaluation, type AlarmRuntime } from "./alarm-cron";
import type { AlarmRule } from "./alarm-rules";

const T0 = Date.parse("2026-12-06T08:00:00.000Z");

function makeRuntime(
  overrides: Partial<AlarmRuntime> & { rules?: AlarmRule[]; cooldowns?: Record<string, number> } = {},
) {
  const cooldowns: Record<string, number> = overrides.cooldowns ?? {};
  const calls: string[] = [];
  const runtime: AlarmRuntime = {
    listRules: async () => overrides.rules ?? [],
    loadMetrics: overrides.loadMetrics ?? (async () => null),
    readCooldown: async (id) => cooldowns[id] ?? 0,
    saveCooldown: async (id) => {
      calls.push(`cooldown:${id}`);
      cooldowns[id] = T0;
    },
    send: overrides.send ?? (async () => true),
    ...overrides,
  };
  return { runtime, calls, cooldowns };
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
    expect(calls).toContain("cooldown:r1");
    expect(cooldowns["r1"]).toBe(T0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("冷却期内不重复触发、不发送", async () => {
    const rules: AlarmRule[] = [{ id: "r1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }];
    const { runtime, calls } = makeRuntime({ cooldowns: { r1: T0 - 60_000 } });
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
    expect(cooldowns["r1"]).toBeUndefined();
    expect(onDeliveryFailed).toHaveBeenCalledTimes(1);
  });
});
