import { describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { createAlarmRuntime, type AlarmCostScope } from "./alarm-runtime";
import { runAlarmEvaluation } from "./alarm-cron";
import type { AlarmRule } from "./alarm-rules";
import type { KvLike } from "../infra/cache";

const NOW = Date.parse("2026-12-06T08:00:00.000Z");

function mockKv(): KvLike & { __map: Map<string, string> } {
  const map = new Map<string, string>();
  const kv = {
    get: async (k: string) => map.get(k) ?? null,
    put: async (k: string, v: unknown) => {
      map.set(k, String(v));
    },
    delete: async (k: string) => {
      map.delete(k);
    },
    __map: map,
  };
  return kv as unknown as KvLike & { __map: Map<string, string> };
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

/** 作用域测试播种：campaign/offer/转化 + 成本注入。 */
interface ScopedSeed {
  campaignId?: string;
  offerId?: string;
  revenue?: number;
  status?: string;
  atMs?: number;
}

function seedConversion(db: any, id: string, input: ScopedSeed = {}) {
  return db
    .prepare(
      `INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, created_at, capacity_counted, revenue, status)
       VALUES(?, 'click-s', ?, ?, ?, 1, ?, ?)`,
    )
    .bind(
      id,
      input.campaignId ?? null,
      input.offerId ?? "1",
      new Date(input.atMs ?? NOW - 2 * 3_600_000).toISOString(),
      input.revenue ?? 0,
      input.status ?? "approved",
    )
    .run();
}

function insertCampaign(db: any, id: number, state = "active", archivedAt: string | null = null) {
  db.raw.exec(
    `INSERT INTO campaigns (id, name, state, archived_at) VALUES (${id}, 'C${id}', '${state}', ${archivedAt ? `'${archivedAt}'` : "NULL"})`,
  );
}

function insertOffer(
  db: any,
  id: number,
  opts: { status?: string; archivedAt?: string | null; capEnabled?: number; dailyCap?: number | null } = {},
) {
  db.raw.exec(
    `INSERT INTO offers (id, name, url, status, archived_at, conversion_cap_enabled, daily_cap)
     VALUES (${id}, 'O${id}', 'https://o${id}.example', '${opts.status ?? "active"}', ${opts.archivedAt ? `'${opts.archivedAt}'` : "NULL"}, ${opts.capEnabled ?? 0}, ${opts.dailyCap ?? "NULL"})`,
  );
}

function insertCapCounter(db: any, offerId: number, dayUsed: number) {
  db.raw.exec(
    `INSERT INTO offer_capacity_counters (offer_id, total_used, day_key, day_used, updated_at)
     VALUES ('${offerId}', ${dayUsed}, '2026-12-06', ${dayUsed}, '2026-12-06T08:00:00.000Z')`,
  );
}

function captureCost(cost: number | null) {
  const calls: Array<AlarmCostScope | undefined> = [];
  return {
    calls,
    cost: async (scope?: AlarmCostScope) => {
      calls.push(scope);
      return cost;
    },
  };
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
      now: () => NOW,
      fetchImpl: send as unknown as typeof fetch,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired.map((f) => f.ruleId)).toEqual(["roi1"]);
    expect(fired[0]).toMatchObject({ scopeType: "account", scopeId: "account", targetLabel: "Account" });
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
      now: () => NOW,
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
      now: () => NOW,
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
      now: () => NOW,
      fetchImpl: send as unknown as typeof fetch,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired).toEqual([]);
    expect(await kv.get("alarm:cooldown:roi1:account:account")).toBeNull();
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

  it("capHit 规则读取 offer_capacity_counters.day_used / daily_cap 并触发告警（legacy account 作用域）", async () => {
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
      now: () => NOW,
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
      now: () => NOW,
      fetchImpl: send as unknown as typeof fetch,
    });
    expect(await runAlarmEvaluation(runtime, NOW)).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("createAlarmRuntime 作用域化（#1185 D4 F4）", () => {
  it("campaign 通配 ROI：逐活跃 campaign 过滤收入+AE 成本，只有亏损目标触发且冷却按目标隔离", async () => {
    const db = await createTestD1();
    insertCampaign(db, 1);
    insertCampaign(db, 2);
    await seedConversion(db, "c1-rev", { campaignId: "1", revenue: 40 }); // cost 100 → roi -0.6（亏）
    await seedConversion(db, "c2-rev", { campaignId: "2", revenue: 500 }); // cost 100 → roi 4.0（赚）
    const cost = captureCost(100);
    const kv = mockKv();
    const send = vi.fn(async () => ({ ok: true }) as Response);
    const rules: AlarmRule[] = [
      {
        id: "wild-roi",
        metric: "roi",
        channel: "feishu",
        roiBelow: 0,
        cooldownMs: 3_600_000,
        scopeType: "campaign",
        campaignId: "*",
      },
    ];
    const runtime = createAlarmRuntime({
      db,
      kv,
      listRules: async () => rules,
      feishuWebhook: "https://hook.example/x",
      cost: cost.cost,
      now: () => NOW,
      fetchImpl: send as unknown as typeof fetch,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired).toHaveLength(1);
    expect(fired[0]).toMatchObject({
      ruleId: "wild-roi",
      scopeType: "campaign",
      scopeId: "1",
      targetLabel: "Campaign 1",
    });
    // AE 成本按目标过滤：目标 1、2 各查一次，带正确 campaignId 参数。
    expect(cost.calls).toEqual([{ campaignId: "1" }, { campaignId: "2" }]);
    // 冷却键 ruleId:scopeType:scopeId —— 只有触发目标写入，且不写 ruleId 旧键。
    expect(await kv.get("alarm:cooldown:wild-roi:campaign:1")).not.toBeNull();
    expect(await kv.get("alarm:cooldown:wild-roi:campaign:2")).toBeNull();
    expect(await kv.get("alarm:cooldown:wild-roi")).toBeNull();
    // 飞书卡片携带目标标签，便于群内定位是哪个 Campaign。
    const arg = send.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(arg?.[1]?.body ?? "{}"));
    expect(JSON.stringify(body)).toContain("[Campaign 1]");
    expect(JSON.stringify(body)).not.toContain("[Campaign 2]");
  });

  it("campaign 通配转化骤降：A 骤降触发、B 平稳不触发（作用域隔离）", async () => {
    const db = await createTestD1();
    insertCampaign(db, 1);
    insertCampaign(db, 2);
    const current = NOW - 2 * 3_600_000;
    const previous = NOW - 26 * 3_600_000;
    for (let i = 0; i < 2; i++) await seedConversion(db, `a-cur-${i}`, { campaignId: "1", atMs: current });
    for (let i = 0; i < 100; i++) await seedConversion(db, `a-prev-${i}`, { campaignId: "1", atMs: previous });
    for (let i = 0; i < 90; i++) await seedConversion(db, `b-cur-${i}`, { campaignId: "2", atMs: current });
    for (let i = 0; i < 100; i++) await seedConversion(db, `b-prev-${i}`, { campaignId: "2", atMs: previous });
    const rules: AlarmRule[] = [
      {
        id: "wild-drop",
        metric: "conversionDrop",
        channel: "feishu",
        conversionDropRate: 0.5,
        cooldownMs: 3_600_000,
        scopeType: "campaign",
        campaignId: "*",
      },
    ];
    const runtime = createAlarmRuntime({
      db,
      kv: mockKv(),
      listRules: async () => rules,
      feishuWebhook: "",
      cost: async () => null,
      now: () => NOW,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired.map((f) => f.scopeId)).toEqual(["1"]);
    expect(fired[0].message).toContain("100");
    expect(fired[0].message).toContain("2");
  });

  it("offer 作用域 ROI：AE 成本带 offerId 过滤（blob2），只有目标 offer 被评估", async () => {
    const db = await createTestD1();
    insertOffer(db, 1);
    insertOffer(db, 2);
    await seedConversion(db, "o1-rev", { campaignId: "11", offerId: "1", revenue: 40 }); // cost 100 → -0.6
    await seedConversion(db, "o2-rev", { campaignId: "11", offerId: "2", revenue: 500 }); // cost 100 → 4.0
    const cost = captureCost(100);
    const rules: AlarmRule[] = [
      {
        id: "offer-roi",
        metric: "roi",
        channel: "feishu",
        roiBelow: 0,
        cooldownMs: 3_600_000,
        scopeType: "offer",
        offerId: "1",
      },
    ];
    const runtime = createAlarmRuntime({
      db,
      kv: mockKv(),
      listRules: async () => rules,
      feishuWebhook: "",
      cost: cost.cost,
      now: () => NOW,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired.map((f) => f.scopeId)).toEqual(["1"]);
    expect(fired[0]).toMatchObject({ scopeType: "offer", targetLabel: "Offer 1" });
    expect(cost.calls).toEqual([{ offerId: "1" }]);
  });

  it("offer 通配 capHit：逐活跃 offer 读容量，只触发触顶目标；campaign 作用域 capHit 被跳过", async () => {
    const db = await createTestD1();
    insertOffer(db, 1, { capEnabled: 1, dailyCap: 100 });
    insertOffer(db, 2, { capEnabled: 1, dailyCap: 100 });
    insertOffer(db, 3, { capEnabled: 1, dailyCap: 100, archivedAt: "2026-12-01T00:00:00.000Z" });
    insertCapCounter(db, 1, 10);
    insertCapCounter(db, 2, 95);
    insertCapCounter(db, 3, 99);
    const cost = vi.fn(async () => {
      throw new Error("capHit should not query AE cost");
    });
    const rules: AlarmRule[] = [
      {
        id: "offer-cap",
        metric: "capHit",
        channel: "feishu",
        capRatio: 0.9,
        cooldownMs: 3_600_000,
        scopeType: "offer",
        offerId: "*",
      },
      {
        id: "campaign-cap",
        metric: "capHit",
        channel: "feishu",
        capRatio: 0.9,
        cooldownMs: 3_600_000,
        scopeType: "campaign",
        campaignId: "1",
      },
    ];
    insertCampaign(db, 1);
    const kv = mockKv();
    const runtime = createAlarmRuntime({
      db,
      kv,
      listRules: async () => rules,
      feishuWebhook: "",
      cost,
      now: () => NOW,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired.map((f) => `${f.ruleId}:${f.scopeType}:${f.scopeId}`)).toEqual(["offer-cap:offer:2"]);
    expect(fired[0].message).toContain("95/100");
    expect(fired[0].targetLabel).toBe("Offer 2");
    expect(cost).not.toHaveBeenCalled();
    expect(await kv.get("alarm:cooldown:offer-cap:offer:2")).not.toBeNull();
    expect(await kv.get("alarm:cooldown:campaign-cap:campaign:1")).toBeNull();
  });

  it("具体目标归档/缺失 → 跳过且不查 AE 成本", async () => {
    const db = await createTestD1();
    insertCampaign(db, 1);
    insertCampaign(db, 2, "active", "2026-12-01T00:00:00.000Z");
    const cost = captureCost(100);
    const rules: AlarmRule[] = [
      {
        id: "archived-c",
        metric: "roi",
        channel: "feishu",
        roiBelow: 0,
        cooldownMs: 3_600_000,
        scopeType: "campaign",
        campaignId: "2",
      },
      {
        id: "missing-c",
        metric: "roi",
        channel: "feishu",
        roiBelow: 0,
        cooldownMs: 3_600_000,
        scopeType: "campaign",
        campaignId: "999",
      },
      {
        id: "missing-o",
        metric: "roi",
        channel: "feishu",
        roiBelow: 0,
        cooldownMs: 3_600_000,
        scopeType: "offer",
        offerId: "888",
      },
    ];
    const runtime = createAlarmRuntime({
      db,
      kv: mockKv(),
      listRules: async () => rules,
      feishuWebhook: "",
      cost: cost.cost,
      now: () => NOW,
    });
    expect(await runAlarmEvaluation(runtime, NOW)).toEqual([]);
    expect(cost.calls).toEqual([]);
  });

  it("同一目标的多条 ROI 规则共享本轮 AE 成本缓存（每目标每轮只查一次）", async () => {
    const db = await createTestD1();
    insertCampaign(db, 1);
    await seedConversion(db, "c1-rev", { campaignId: "1", revenue: 40 });
    const cost = captureCost(100);
    const rules: AlarmRule[] = [
      {
        id: "roi-a",
        metric: "roi",
        channel: "feishu",
        roiBelow: -0.5,
        cooldownMs: 3_600_000,
        scopeType: "campaign",
        campaignId: "1",
      },
      {
        id: "roi-b",
        metric: "roi",
        channel: "feishu",
        roiBelow: 0,
        cooldownMs: 3_600_000,
        scopeType: "campaign",
        campaignId: "1",
      },
    ];
    const runtime = createAlarmRuntime({
      db,
      kv: mockKv(),
      listRules: async () => rules,
      feishuWebhook: "",
      cost: cost.cost,
      now: () => NOW,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired.map((f) => f.ruleId)).toEqual(["roi-a", "roi-b"]); // -0.6 < -0.5 且 < 0
    expect(cost.calls).toEqual([{ campaignId: "1" }]);
  });

  it("通配迭代有界：52 个活跃 campaign 只评估前 50 个（LIMIT ALARM_WILDCARD_LIMIT）", async () => {
    const db = await createTestD1();
    for (let i = 1; i <= 52; i++) insertCampaign(db, i);
    const cost = captureCost(100); // 收入 0 → roi -1，全部亏损
    const rules: AlarmRule[] = [
      {
        id: "wild-roi",
        metric: "roi",
        channel: "feishu",
        roiBelow: 0,
        cooldownMs: 3_600_000,
        scopeType: "campaign",
        campaignId: "*",
      },
    ];
    const runtime = createAlarmRuntime({
      db,
      kv: mockKv(),
      listRules: async () => rules,
      feishuWebhook: "",
      cost: cost.cost,
      now: () => NOW,
    });
    const fired = await runAlarmEvaluation(runtime, NOW);
    expect(fired).toHaveLength(50);
    expect(fired.map((f) => f.scopeId)).toEqual(Array.from({ length: 50 }, (_, i) => String(i + 1)));
    expect(cost.calls).toHaveLength(50);
  });
});
