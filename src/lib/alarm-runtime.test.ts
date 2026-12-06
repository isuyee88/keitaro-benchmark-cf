import { describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { createAlarmRuntime, type AlarmRuntimeDeps } from "./alarm-runtime";
import { runAlarmEvaluation } from "./alarm-cron";
import type { AlarmRule } from "./alarm-rules";
import type { KvLike } from "../infra/cache";

const NOW = Date.parse("2026-12-06T08:00:00.000Z");

function mockKv(): KvLike {
  const map = new Map<string, string>();
  return {
    get: async (k) => map.get(k) ?? null,
    put: async (k, v) => {
      map.set(k, String(v));
    },
    delete: async (k) => {
      map.delete(k);
    },
  };
}

function seedRevenue(
  db: { prepare(sql: string): { bind(...p: unknown[]): { run(): Promise<unknown> } } },
  revenue: number,
) {
  return db
    .prepare(
      "INSERT INTO conversions(conversion_id, click_id, offer_id, created_at, capacity_counted, revenue) VALUES(?, 'click-r', '1', ?, 1, ?)",
    )
    .bind(`rev-${revenue}`, new Date(NOW - 3_600_000).toISOString(), revenue)
    .run();
}

describe("createAlarmRuntime + runAlarmEvaluation（#953 composite 运行时）", () => {
  it("ROI 规则命中 → 发飞书卡片 + 记冷却", async () => {
    const db = await createTestD1();
    await seedRevenue(db as never, 40); // cost 100 → roi -0.6
    const rules: AlarmRule[] = [{ id: "roi1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }];
    const send = vi.fn(async () => ({ ok: true }) as Response);
    const runtime = createAlarmRuntime({
      db,
      kv: mockKv(),
      listRules: async () => rules,
      feishuWebhook: "https://hook.example/x",
      cost: async () => 100,
      fetchImpl: send as unknown as typeof fetch,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired.map((f) => f.ruleId)).toEqual(["roi1"]);
    expect(send).toHaveBeenCalledTimes(1);
    const arg = send.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(arg?.[1]?.body ?? "{}"));
    expect(body.msg_type).toBe("interactive");
  });

  it("指标不可用（cost null）→ ROI 不命中，不发送", async () => {
    const db = await createTestD1();
    const rules: AlarmRule[] = [{ id: "roi1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }];
    const send = vi.fn(async () => ({ ok: true }) as Response);
    const runtime = createAlarmRuntime({
      db,
      kv: mockKv(),
      listRules: async () => rules,
      feishuWebhook: "https://hook.example/x",
      cost: async () => null,
      fetchImpl: send as unknown as typeof fetch,
    });
    expect(await runAlarmEvaluation(runtime, NOW)).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("空 webhook + 命中 → 仍评估/记冷却，但 sender 吞掉（不发）", async () => {
    const db = await createTestD1();
    await seedRevenue(db as never, 40);
    const rules: AlarmRule[] = [{ id: "roi1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }];
    const send = vi.fn(async () => ({ ok: true }) as Response);
    const runtime = createAlarmRuntime({
      db,
      kv: mockKv(),
      listRules: async () => rules,
      feishuWebhook: "",
      cost: async () => 100,
      fetchImpl: send as unknown as typeof fetch,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired.map((f) => f.ruleId)).toEqual(["roi1"]); // 仍命中
    expect(send).not.toHaveBeenCalled(); // webhook 为空 → sender 不发
  });
});
