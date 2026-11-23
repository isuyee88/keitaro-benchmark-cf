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
  afterEach(() => fixture.DB.close());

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
});
