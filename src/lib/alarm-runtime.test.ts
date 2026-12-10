import { describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { createAlarmRuntime } from "./alarm-runtime";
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

  it("webhook 投递失败（500）→ 不写入 cooldown 且记录 admin_logs(delivery_failed)", async () => {
    const db = await createTestD1();
    const kv = mockKv();
    await seedRevenue(db as never, 40);
    const rules: AlarmRule[] = [{ id: "roi1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }];
    const send = vi.fn(async () => ({ ok: false, status: 500 }) as Response);
    const runtime = createAlarmRuntime({
      db,
      kv,
      listRules: async () => rules,
      feishuWebhook: "https://hook.example/x",
      cost: async () => 100,
      fetchImpl: send as unknown as typeof fetch,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired).toEqual([]);
    expect(await kv.get("alarm:cooldown:roi1")).toBeNull();
    const logs = (
      await db.prepare("SELECT category, action, entity_id, error FROM admin_logs WHERE category = 'alarm'").all()
    ).results as Array<{ category: string; action: string; entity_id: string; error: string }>;
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      category: "alarm",
      action: "delivery_failed",
      entity_id: "roi1",
    });
  });

  it("capHit 规则读取 offer_capacity_counters.day_used / daily_cap 并触发告警", async () => {
    const db = await createTestD1();
    db.raw.exec(`
      INSERT INTO offers (id, name, url, status, conversion_cap_enabled, daily_cap)
      VALUES (1, 'Cap Offer', 'https://offer.example', 'active', 1, 100);
      INSERT INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at)
      VALUES ('1', 95, '2026-12-06', 95, '2026-12-06T08:00:00.000Z');
    `);
    const rules: AlarmRule[] = [
      { id: "cap1", metric: "capHit", channel: "feishu", capRatio: 0.9, cooldownMs: 3_600_000 },
    ];
    const send = vi.fn(async () => ({ ok: true }) as Response);
    const runtime = createAlarmRuntime({
      db,
      kv: mockKv(),
      listRules: async () => rules,
      feishuWebhook: "https://hook.example/x",
      cost: async () => null,
      fetchImpl: send as unknown as typeof fetch,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired.map((f) => f.ruleId)).toEqual(["cap1"]);
    expect(fired[0].message).toContain("95/100");
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("capHit 无启用日 cap 的 Offer 时安全返回 null 且不误报", async () => {
    const db = await createTestD1();
    const rules: AlarmRule[] = [
      { id: "cap1", metric: "capHit", channel: "feishu", capRatio: 0.9, cooldownMs: 3_600_000 },
    ];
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
});
