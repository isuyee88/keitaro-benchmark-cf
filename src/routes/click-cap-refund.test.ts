// #442：Limit clicks 名额泄漏——选定 Flow 即扣名额，但点击最终经 send_to_campaign 转走、或下游交付失败时，
// 已扣的名额必须对称退还（releaseFlowClick），否则上限被未落地/失败的点击提前耗尽。
// 本文件用真实 D1 + 真实路由（非 mock live config）驱动完整点击链，UNIQUE_DO 用 mock 承载
// reserveFlowClick/releaseFlowClick，断言「转走 / 下游失败」两条路径都会调用退还。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { independentFixture, runtimeOrigin, runtimeSecret } from "../lib/testing/independent-runtime-fixture";
import { createCt3 } from "../lib/ct3";
import { syncCampaignConfig } from "../lib/campaign-config";
import { syncCampaignFlows } from "../lib/flow-config";
import { resetLiveConfigCacheMemos } from "../lib/live-config-cache";
import { resetCapacityMemo } from "../lib/offer-capacity-cache";
import { resetIpReputationGenerationMemo } from "../lib/ip-reputation-lookup";
import { FLOW_CAP_TELEMETRY_INDEX, resetFlowCapTelemetryForTest } from "../lib/flow-cap-telemetry";

const ua = "Mozilla/5.0";
// per_hour cap（短窗口，不触发 all_time 的终身账本读取，简化测试数据面）。
const cappedFilter = JSON.stringify({
  version: 2,
  mode: "AND",
  rows: [{ type: "limit_clicks", mode: "IS", match: "exact", values: ["1"], window: "per_hour" }],
});
const RESERVATION_ID = "res-1";

describe("Limit clicks cap refund (#442)", () => {
  let fixture: Awaited<ReturnType<typeof independentFixture>>;
  let values: Map<string, string>;
  const ct3 = createCt3();
  const isUnique = vi.fn();
  const reserve = vi.fn();
  const release = vi.fn();

  beforeEach(async () => {
    resetLiveConfigCacheMemos();
    resetFlowCapTelemetryForTest();
    fixture = await independentFixture("before_click", true);
    // 子 Campaign 6 + 落地 flow 7（与 click-transfer 同型）；flow 2 具体配置由各用例设置。
    fixture.DB.raw.exec(`
      INSERT INTO campaigns(id,name,cost,default_offer_id,default_source_id) VALUES(6,'Child',99,'4','88');
      INSERT INTO flows(id,campaign_id,name,offer_id) VALUES(7,'6','Child flow','4');
    `);
    values = new Map();
    fixture.env.DOMAIN_CONFIG_CACHE = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => {
        values.set(key, value);
      },
      delete: async (key: string) => {
        values.delete(key);
      },
    } as unknown as KVNamespace;
    isUnique.mockReset().mockResolvedValue({ isUnique: true });
    reserve.mockReset().mockResolvedValue({ admitted: true, count: 1, reservationId: RESERVATION_ID });
    release.mockReset().mockResolvedValue({ released: true });
    fixture.env.UNIQUE_DO = {
      idFromName: (name: string) => name,
      get: () => ({ isUnique, reserveFlowClick: reserve, releaseFlowClick: release }),
    } as unknown as DurableObjectNamespace;
    fixture.env.ANALYTICS_SQL = {
      query: vi.fn().mockResolvedValue({ data: [] }),
    } as unknown as AnalyticsSQLBinding;
    await publish();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fixture.DB.close();
  });

  async function publish() {
    for (const id of ["1", "6"]) {
      const row = await fixture.DB.prepare("SELECT * FROM campaigns WHERE id=?").bind(id).first();
      await syncCampaignConfig(fixture.env.DOMAIN_CONFIG_CACHE, { ...row, id });
      await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, id);
    }
  }

  const click = async (flowId = "") =>
    app.request(
      `${runtimeOrigin}/c/${await ct3.sign({ ...fixture.root, flowId, sourceId: "9" }, runtimeSecret)}`,
      { headers: { "user-agent": ua, "cf-connecting-ip": "1.2.3.4" } },
      fixture.env,
    );

  it("records cap-src and d1From so AE d7 can be split into steady-state and cold clicks", async () => {
    // #perf 归因：稳态（容量判定命中边缘缓存）与冷击（回源 D1）必须在同一响应里可区分，
    // 否则 d7 的 P95 没法按验收口径分列。flow 2 走主 302（无直接 URL / action）。
    await fixture.DB.prepare(
      "UPDATE flows SET landing_offer_mode='paired',offer_id='4',direct_url=NULL,action_type=NULL,action_payload=NULL WHERE id=2",
    ).run();
    await publish();
    values.set("livecfg:v1:version", "cap-src-version-1");
    resetCapacityMemo();

    const cold = await click();
    expect(cold.status).toBe(302);
    expect(cold.headers.get("server-timing") ?? "").toContain("cap-src:d1");
    expect(fixture.writeClick).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fixture.writeClick.mock.calls[0][0].blobs[19]).d1From).toContain("cap-src:d1");
    expect(JSON.parse(fixture.writeClick.mock.calls[0][0].blobs[19]).performance).toMatchObject({
      config_loaded_ms: expect.any(Number),
      ipdb_wait_ms: 0,
      ipdb_wait_mode: "disabled",
      route_ready_ms: expect.any(Number),
      isolate_first_click: expect.any(Boolean),
      cache: {
        config: "d1",
        config_reads: {
          version: { state: "kv", token: "cap-src-version-1", ms: expect.any(Number) },
          epoch: { state: "kv", token: null, ms: expect.any(Number) },
          memo: { state: "miss" },
        },
        offer_capacity: "d1",
      },
    });

    fixture.writeClick.mockClear();
    const warm = await click();
    expect(warm.status).toBe(302);
    expect(warm.headers.get("server-timing") ?? "").toMatch(/cap-src:(memo|cache|kv)/);
    expect(fixture.writeClick).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fixture.writeClick.mock.calls[0][0].blobs[19]).d1From ?? "").not.toContain("cap-src:d1");
    expect(JSON.parse(fixture.writeClick.mock.calls[0][0].blobs[19]).performance.cache).toMatchObject({
      config_reads: {
        version: { state: "memo", token: "cap-src-version-1", ms: 0 },
        memo: { state: "hit" },
      },
    });
  });

  it("refunds the selected Flow's reserved slot when it transfers to another Campaign", async () => {
    // flow 2：命中 limit_clicks 上限过滤器 + send_to_campaign 转走 → 点击不落在 flow 2 上，名额应退还。
    await fixture.DB.prepare(
      "UPDATE flows SET landing_offer_mode='paired',action_type='send_to_campaign',action_payload='6',filters=? WHERE id=2",
    )
      .bind(cappedFilter)
      .run();
    await publish();
    const response = await click(); // flowId 空 → 不 token 钉死，flow 2 经过滤器/权重选中并预留名额。
    expect(response.status).toBe(302);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(reserve).toHaveBeenCalledWith({ flowId: "2", caps: [{ window: "per_hour", limit: 1 }] });
    // 转走成功：仅退还父 flow 2 的预留，终端 flow 7 无名额不退还。
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith({ flowId: "2", reservationId: RESERVATION_ID });
  });

  it("records actual synchronous IPDB wait separately from cache lookup durations", async () => {
    resetIpReputationGenerationMemo();
    await fixture.DB.prepare(
      "UPDATE flows SET landing_offer_mode='paired',offer_id='4',direct_url=NULL,action_type=NULL,action_payload=NULL WHERE id=2",
    ).run();
    await fixture.DB.prepare("INSERT OR REPLACE INTO app_settings(key,value) VALUES('ip_reputation',?)")
      .bind(JSON.stringify({ enabled: true, observeOnly: false }))
      .run();
    await fixture.DB.prepare("INSERT OR REPLACE INTO app_settings(key,value) VALUES('bots',?)")
      .bind(JSON.stringify({ evidenceMode: "enforce" }))
      .run();
    await publish();
    values.set("livecfg:v1:version", "ipdb-timing-test");
    fixture.env.IP_DB_CACHE = {
      get: vi.fn(async (key: string) => {
        if (key === "ipdb:idx:gen") {
          await new Promise((resolve) => setTimeout(resolve, 60));
          return "telemetry-test";
        }
        if (key === "ipdb:idx:telemetry-test:meta") {
          await new Promise((resolve) => setTimeout(resolve, 60));
          return '{"version":2,"generation":"telemetry-test","complete":true}';
        }
        return null;
      }),
    } as unknown as KVNamespace;

    const response = await click();
    expect(response.status).toBe(302);
    const telemetry = JSON.parse(fixture.writeClick.mock.calls[0][0].blobs[19]).performance;
    expect(telemetry.ipdb_wait_mode).toBe("bot_enforce");
    expect(telemetry.ipdb_wait_ms).toBeGreaterThan(0);
    expect(telemetry.cache.ipdb_generation).toBe("telemetry-test");
    expect(telemetry.cache.ipdb).toMatchObject({
      generation: { kv: { outcome: "value", ms: expect.any(Number) } },
      metadata: { kv: { outcome: "value", ms: expect.any(Number) } },
      bucket: { kv: { outcome: "empty", ms: expect.any(Number) } },
    });
    expect(telemetry.route_ready_ms).toBeGreaterThanOrEqual(telemetry.config_loaded_ms + telemetry.ipdb_wait_ms - 1);
    resetIpReputationGenerationMemo();
  });

  it("refunds the terminal Flow's reserved slot when downstream delivery fails", async () => {
    // flow 2：命中 limit_clicks 上限过滤器 + paired 指向不存在的 offer(999) → 下游 404，名额应退还。
    await fixture.DB.prepare(
      "UPDATE flows SET landing_offer_mode='paired',offer_id='999',action_type=NULL,action_payload=NULL,filters=? WHERE id=2",
    )
      .bind(cappedFilter)
      .run();
    await publish();
    const response = await click();
    expect(response.status).toBe(404);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith({ flowId: "2", reservationId: RESERVATION_ID });
  });

  it("writes release_unavailable AE telemetry when releaseFlowClick throws and keeps the redirect", async () => {
    // flow 2：命中 limit_clicks + send_to_campaign 转走 → 父 flow 预留应退还；但 DO 退还失败时只告警+遥测，点击照常 302。
    await fixture.DB.prepare(
      "UPDATE flows SET landing_offer_mode='paired',action_type='send_to_campaign',action_payload='6',filters=? WHERE id=2",
    )
      .bind(cappedFilter)
      .run();
    await publish();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const writeAe = vi.fn();
    fixture.env.CACHE_AE = { writeDataPoint: writeAe } as unknown as AnalyticsEngineDataset;
    release.mockReset().mockRejectedValue(new Error("release down"));

    const response = await click();
    // Release failure is ignored: the redirect still succeeds and the reservation was attempted once.
    expect(response.status).toBe(302);
    expect(reserve).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith({ flowId: "2", reservationId: RESERVATION_ID });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "flow_cap_release_unavailable", flowId: "2", error: "Error: release down" }),
    );
    const capPoints = writeAe.mock.calls
      .map(([point]) => point)
      .filter((point) => point?.indexes?.[0] === FLOW_CAP_TELEMETRY_INDEX);
    expect(capPoints).toHaveLength(1);
    expect(capPoints[0].indexes).toEqual([FLOW_CAP_TELEMETRY_INDEX, "release_unavailable"]);
    expect(capPoints[0].blobs).toEqual(["1", "2"]);
    expect(capPoints[0].doubles).toEqual([expect.any(Number)]);
  });
});
