// alarm-rules-store.test.ts —— 告警规则 D1 持久化（#953 + #1185 作用域）。
// 用 createTestD1（node:sqlite + 完整迁移链）执行真实 SQL 语义；原先的 Miniflare/workerd 启动在
// 本机 Windows 工作树因 workerd 无法在系统临时目录创建 CacheObject 而失败（同仓既有 Miniflare 测试亦如此），
// 故统一走仓库的 sqlite-d1 测试基座（迁移链语义另见 alarm-rules-migration.test.ts）。
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  alarmScopeTargetExists,
  deleteAlarmRule,
  getAlarmRule,
  listActiveAlarmScopeTargets,
  listAllAlarmRules,
  listEnabledAlarmRules,
  upsertAlarmRule,
} from "./alarm-rules-store";
import { ALARM_WILDCARD } from "./alarm-rules";
import { createTestD1 } from "./testing/sqlite-d1";

describe("alarm_rules store (real SQLite via sqlite-d1, #953 + #1185 scope)", () => {
  let DB: any;

  beforeAll(async () => {
    DB = await createTestD1();
    // 清掉 0094 seed，聚焦 store CRUD/作用域语义（seed 语义见 alarm-rules-migration.test.ts）。
    DB.raw.exec("DELETE FROM alarm_rules");
  });

  afterAll(() => DB.close());

  it("upsert + list round-trips an account ROI rule with account defaults", async () => {
    await upsertAlarmRule(DB, { id: "r1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 });
    const rules = await listEnabledAlarmRules(DB);
    expect(rules).toEqual([
      {
        id: "r1",
        metric: "roi",
        channel: "feishu",
        roiBelow: 0,
        cooldownMs: 3_600_000,
        scopeType: "account",
        enabled: true,
      },
    ]);
  });

  it("upsert replace keeps a single row; capHit stores cap_ratio", async () => {
    await upsertAlarmRule(DB, { id: "r1", metric: "roi", channel: "feishu", roiBelow: -0.5, cooldownMs: 60_000 });
    await upsertAlarmRule(DB, { id: "r2", metric: "capHit", channel: "feishu", capRatio: 0.9, cooldownMs: 3_600_000 });
    const rules = await listEnabledAlarmRules(DB);
    expect(rules.length).toBe(2);
    const cap = rules.find((r) => r.id === "r2");
    expect(cap?.metric).toBe("capHit");
    expect(cap?.capRatio).toBe(0.9);
  });

  it("delete is idempotent", async () => {
    await deleteAlarmRule(DB, "r1");
    await deleteAlarmRule(DB, "r1");
    const rules = await listEnabledAlarmRules(DB);
    expect(rules.map((r) => r.id)).toEqual(["r2"]);
  });

  it("round-trips scoped campaign/offer rules; disabled rules are excluded from enabled list but visible in listAll/get", async () => {
    await upsertAlarmRule(DB, {
      id: "scoped:campaign-roi",
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: ALARM_WILDCARD,
      enabled: false,
    });
    await upsertAlarmRule(DB, {
      id: "scoped:offer-cap",
      metric: "capHit",
      channel: "console",
      capRatio: 0.9,
      cooldownMs: 1_800_000,
      scopeType: "offer",
      offerId: "7",
    });

    const enabled = await listEnabledAlarmRules(DB);
    expect(enabled.map((r) => r.id)).not.toContain("scoped:campaign-roi");
    const offerRule = enabled.find((r) => r.id === "scoped:offer-cap");
    expect(offerRule).toMatchObject({ scopeType: "offer", offerId: "7", enabled: true, capRatio: 0.9 });

    const all = await listAllAlarmRules(DB);
    const campaignRule = all.find((r) => r.id === "scoped:campaign-roi");
    expect(campaignRule).toMatchObject({ scopeType: "campaign", campaignId: "*", enabled: false, roiBelow: 0 });
    expect(campaignRule?.offerId).toBeUndefined();

    const fetched = await getAlarmRule(DB, "scoped:campaign-roi");
    expect(fetched).toMatchObject({
      id: "scoped:campaign-roi",
      enabled: false,
      scopeType: "campaign",
      campaignId: "*",
    });
    expect(await getAlarmRule(DB, "missing-rule")).toBeNull();
  });

  it("legacy rows written without scope columns read back as account scope", async () => {
    DB.raw.exec(
      "INSERT INTO alarm_rules (id, metric, channel, roi_below, cooldown_ms) VALUES ('legacy-row', 'roi', 'feishu', 0, 3600000)",
    );
    const rule = await getAlarmRule(DB, "legacy-row");
    expect(rule).toMatchObject({ id: "legacy-row", scopeType: "account", enabled: true, roiBelow: 0 });
  });

  it("scope target existence skips archived/missing campaigns & offers", async () => {
    DB.raw.exec(`
      INSERT INTO campaigns (id, name, state, archived_at) VALUES
        (1, 'Active Campaign', 'active', NULL),
        (2, 'Archived Campaign', 'active', '2026-12-01T00:00:00.000Z'),
        (3, 'Inactive Campaign', 'inactive', NULL);
      INSERT INTO offers (id, name, url, status, archived_at) VALUES
        (1, 'Active Offer', 'https://a.example', 'active', NULL),
        (2, 'Archived Offer', 'https://b.example', 'active', '2026-12-01T00:00:00.000Z'),
        (3, 'Paused Offer', 'https://c.example', 'paused', NULL);
    `);
    expect(await alarmScopeTargetExists(DB, "campaign", "1")).toBe(true);
    expect(await alarmScopeTargetExists(DB, "campaign", "2")).toBe(false);
    expect(await alarmScopeTargetExists(DB, "campaign", "3")).toBe(true); // 非归档目标可配置（通配迭代跳过 inactive）
    expect(await alarmScopeTargetExists(DB, "campaign", "999")).toBe(false);
    expect(await alarmScopeTargetExists(DB, "offer", "1")).toBe(true);
    expect(await alarmScopeTargetExists(DB, "offer", "2")).toBe(false);
    expect(await alarmScopeTargetExists(DB, "offer", "999")).toBe(false);
    expect(await alarmScopeTargetExists(DB, "account", "account")).toBe(true);
  });

  it("wildcard target enumeration only returns active non-archived targets, bounded by limit", async () => {
    expect(await listActiveAlarmScopeTargets(DB, "campaign")).toEqual(["1"]); // 2 归档、3 inactive
    expect(await listActiveAlarmScopeTargets(DB, "offer")).toEqual(["1"]); // 2 归档、3 paused
    expect(await listActiveAlarmScopeTargets(DB, "account")).toEqual([]);
    // 上限硬夹取：即使传 999 也不超过 ALARM_WILDCARD_LIMIT（50）。
    for (let i = 100; i < 160; i++) {
      DB.raw.exec(`INSERT INTO campaigns (id, name, state) VALUES (${i}, 'C${i}', 'active')`);
    }
    const bounded = await listActiveAlarmScopeTargets(DB, "campaign", 999);
    expect(bounded).toHaveLength(50);
    expect(bounded[0]).toBe("1");
    expect(bounded[1]).toBe("100");
    expect(bounded.at(-1)).toBe("148"); // 1 + 100..148 = 50
  });

  it("skips malformed scoped rows instead of widening them to wildcard", async () => {
    DB.raw.exec("DELETE FROM alarm_rules");
    // 非法直写：scope_type=campaign 但没有 campaign_id → 不能退化成 '*'（全量目标）。
    DB.raw.exec(
      "INSERT INTO alarm_rules (id, metric, channel, roi_below, cooldown_ms, enabled, scope_type, campaign_id, offer_id) " +
        "VALUES ('bad-campaign', 'roi', 'feishu', 0, 60000, 1, 'campaign', NULL, NULL)",
    );
    DB.raw.exec(
      "INSERT INTO alarm_rules (id, metric, channel, roi_below, cooldown_ms, enabled, scope_type, campaign_id, offer_id) " +
        "VALUES ('bad-offer', 'roi', 'feishu', 0, 60000, 1, 'offer', NULL, '  ')",
    );
    DB.raw.exec(
      "INSERT INTO alarm_rules (id, metric, channel, roi_below, cooldown_ms, enabled, scope_type, campaign_id, offer_id) " +
        "VALUES ('good-wild', 'roi', 'feishu', 0, 60000, 1, 'campaign', '*', NULL)",
    );
    expect((await listEnabledAlarmRules(DB)).map((rule) => rule.id)).toEqual(["good-wild"]);
    expect((await listAllAlarmRules(DB)).map((rule) => rule.id)).toEqual(["good-wild"]);
    expect(await getAlarmRule(DB, "bad-campaign")).toBeNull();
  });
});
