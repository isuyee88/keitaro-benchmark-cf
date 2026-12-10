// postback-outbound.test.ts —— 出站引擎单测（#137 PR-1）
// 测试范围：占位符替换/优先级决策/statuses 匹配/offer_parameters 消费
import { afterEach, describe, it, expect, vi } from "vitest";
import {
  buildPostbackRequests,
  sendPostbackRequests,
  hasDeferredPostbackMacro,
  resolvePostbackDeferredMacros,
  findUnknownPostbackMacros,
} from "./postback-outbound";
import { campaignSchema } from "./entities";
import type { ConversionRecord } from "./conversions";
import type { CampaignEntity, SourceEntity, NetworkEntity } from "./postback-outbound";

describe("postback-outbound", () => {
  const mockRec: ConversionRecord = {
    conversionId: "conv_123",
    clickId: "click_456",
    campaignId: "camp_789",
    offerId: "offer_abc",
    flowId: "flow_def",
    landingId: "land_ghi",
    sourceId: "source_jkl",
    revenue: 100.5,
    payout: 50.25,
    cost: 10.1,
    currency: "USD",
    isUnique: true,
    status: "approved",
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("buildPostbackRequests", () => {
    it("attaches the selected configuration owner for later queue logging", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([{ name: "pb1", value: "https://aff.com/pb" }]),
      };

      expect(buildPostbackRequests(mockRec, campaign, null, null)[0]).toMatchObject({
        entityType: "campaign_id",
        entityId: "camp_789",
      });
    });

    it("优先级1: campaign.s2s_postbacks 非空忽略 source/network", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([{ name: "pb1", value: "https://aff.com/pb?click={click_id}", method: "GET" }]),
      };
      const source: SourceEntity = { id: "source_jkl", s2s_postback: "https://source.com/pb" };
      const network: NetworkEntity = { id: "net_1", postback_url: "https://net.com/pb" };

      const reqs = buildPostbackRequests(mockRec, campaign, source, network);

      expect(reqs).toHaveLength(1);
      expect(reqs[0].url).toBe("https://aff.com/pb?click=click_456");
      expect(reqs[0].method).toBe("GET");
    });

    it("优先级2: campaign 无配置降级 source", () => {
      const campaign: CampaignEntity = { id: "camp_789" };
      const source: SourceEntity = {
        id: "source_jkl",
        s2s_postback: "https://source.com/pb?conv={conversion_id}",
      };
      const network: NetworkEntity = { id: "net_1", postback_url: "https://net.com/pb" };

      const reqs = buildPostbackRequests(mockRec, campaign, source, network);

      expect(reqs).toHaveLength(1);
      expect(reqs[0].url).toBe("https://source.com/pb?conv=conv_123");
      expect(reqs[0].method).toBe("GET");
    });

    it("does not send to the affiliate network callback when campaign/source have no outbound configuration", () => {
      const campaign: CampaignEntity = { id: "camp_789" };
      const source: SourceEntity = { id: "source_jkl" };
      const network: NetworkEntity = {
        id: "net_1",
        postback_url: "https://net.com/pb?offer={offer_id}",
      };

      const reqs = buildPostbackRequests(mockRec, campaign, source, network);

      expect(reqs).toEqual([]);
    });

    it("三处配置全无返回空数组", () => {
      const reqs = buildPostbackRequests(mockRec, null, null, null);
      expect(reqs).toEqual([]);
    });

    it("占位符替换: 核心 8 占位符", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([
          {
            name: "pb",
            value:
              "https://a.com/pb?click={click_id}&conv={conversion_id}&rev={revenue}&pay={payout}&cost={cost}&st={status}&off={offer_id}&camp={campaign_id}",
            method: "GET",
          },
        ]),
      };

      const reqs = buildPostbackRequests(mockRec, campaign, null, null);

      expect(reqs[0].url).toBe(
        "https://a.com/pb?click=click_456&conv=conv_123&rev=100.5&pay=50.25&cost=10.1&st=approved&off=offer_abc&camp=camp_789",
      );
    });

    it("占位符大小写不敏感", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([
          { name: "pb", value: "https://a.com/pb?CLICK={CLICK_ID}&rev={Revenue}", method: "GET" },
        ]),
      };

      const reqs = buildPostbackRequests(mockRec, campaign, null, null);

      expect(reqs[0].url).toBe("https://a.com/pb?CLICK=click_456&rev=100.5");
    });

    it("占位符缺失值替换为空串", () => {
      const recPartial: ConversionRecord = {
        conversionId: "conv_123",
        clickId: "click_456",
        offerId: undefined,
        campaignId: undefined,
      };
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([
          { name: "pb", value: "https://a.com/pb?offer={offer_id}&camp={campaign_id}", method: "GET" },
        ]),
      };

      const reqs = buildPostbackRequests(recPartial, campaign, null, null);

      expect(reqs[0].url).toBe("https://a.com/pb?offer=&camp=");
    });

    it("statuses 匹配: 空数组全发", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([{ name: "pb", value: "https://a.com/pb", method: "GET", statuses: [] }]),
      };

      const reqs = buildPostbackRequests(mockRec, campaign, null, null);

      expect(reqs).toHaveLength(1);
    });

    it("statuses 匹配: undefined 全发", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([{ name: "pb", value: "https://a.com/pb", method: "GET" }]),
      };

      const reqs = buildPostbackRequests(mockRec, campaign, null, null);

      expect(reqs).toHaveLength(1);
    });

    it("statuses 匹配: rec.status 在 statuses 内发送", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([
          { name: "pb", value: "https://a.com/pb", method: "GET", statuses: ["approved", "pending"] },
        ]),
      };

      const reqs = buildPostbackRequests(mockRec, campaign, null, null);

      expect(reqs).toHaveLength(1);
    });

    it("statuses 匹配: rec.status 不在 statuses 内跳过", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([
          { name: "pb", value: "https://a.com/pb", method: "GET", statuses: ["rejected", "pending"] },
        ]),
      };

      const reqs = buildPostbackRequests(mockRec, campaign, null, null);

      expect(reqs).toEqual([]);
    });

    it("statuses 匹配: 大小写不敏感", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([
          { name: "pb", value: "https://a.com/pb", method: "GET", statuses: ["APPROVED"] },
        ]),
      };

      const reqs = buildPostbackRequests(mockRec, campaign, null, null);

      expect(reqs).toHaveLength(1);
    });

    it("params 数组追加到 URL（GET）", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([
          {
            name: "pb",
            value: "https://a.com/pb?base=1",
            method: "GET",
            params: [
              { name: "click", value: "{click_id}" },
              { name: "extra", value: "val" },
            ],
          },
        ]),
      };

      const reqs = buildPostbackRequests(mockRec, campaign, null, null);

      expect(reqs[0].url).toContain("base=1");
      expect(reqs[0].url).toContain("click=click_456");
      expect(reqs[0].url).toContain("extra=val");
      expect(reqs[0].method).toBe("GET");
    });

    it("POST method: body = URL 查询串部分", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([
          {
            name: "pb",
            value: "https://a.com/pb",
            method: "POST",
            params: [{ name: "click", value: "{click_id}" }],
          },
        ]),
      };

      const reqs = buildPostbackRequests(mockRec, campaign, null, null);

      expect(reqs[0].url).toBe("https://a.com/pb");
      expect(reqs[0].method).toBe("POST");
      expect(reqs[0].body).toBe("click=click_456");
    });

    it("does not turn Network Offer parameters into conversion outbound parameters", () => {
      const network: NetworkEntity = {
        id: "net_1",
        postback_url: "https://net.com/pb",
        offer_parameters: JSON.stringify([
          { name: "aff_offer_id", value: "{offer_id}" },
          { name: "aff_click_id", value: "{click_id}" },
        ]),
      };

      const reqs = buildPostbackRequests(mockRec, null, null, network);

      expect(reqs).toEqual([]);
    });

    it("does not send to a Network callback even when the conversion has no Offer", () => {
      const recNoOffer: ConversionRecord = { ...mockRec, offerId: undefined };
      const network: NetworkEntity = {
        id: "net_1",
        postback_url: "https://net.com/pb",
        offer_parameters: JSON.stringify([{ name: "aff_offer_id", value: "{offer_id}" }]),
      };

      const reqs = buildPostbackRequests(recNoOffer, null, null, network);

      expect(reqs).toEqual([]);
    });

    it.each([
      "http://127.0.0.1/admin",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/admin",
      "https://user:secret@affiliate.example/pb",
      "https://localhost/pb",
    ])("rejects unsafe outbound URL %s", (value) => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([{ name: "pb", value }]),
      };

      expect(buildPostbackRequests(mockRec, campaign, null, null)).toEqual([]);
    });

    it("多条 s2s_postbacks: 按 statuses 过滤返回匹配的", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([
          { name: "pb1", value: "https://a.com/pb1", method: "GET", statuses: ["approved"] },
          { name: "pb2", value: "https://a.com/pb2", method: "GET", statuses: ["rejected"] },
          { name: "pb3", value: "https://a.com/pb3", method: "GET" },
        ]),
      };

      const reqs = buildPostbackRequests(mockRec, campaign, null, null);

      expect(reqs).toHaveLength(2); // pb1 (approved 匹配) + pb3 (全发)
      expect(reqs[0].url).toBe("https://a.com/pb1");
      expect(reqs[1].url).toBe("https://a.com/pb3");
    });

    it("s2s_postbacks JSON 解析失败返回空", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: "{invalid json",
      };
      const source: SourceEntity = { id: "s1", s2s_postback: "https://source.com/pb" };

      const reqs = buildPostbackRequests(mockRec, campaign, source, null);

      // campaign 解析失败 → 降级 source
      expect(reqs).toHaveLength(1);
      expect(reqs[0].url).toBe("https://source.com/pb");
    });
  });

  // #348：S2S 出站宏扩展（A1 差异表 #26）。口径出处：
  // docs.keitaro.io/en/campaigns-and-streams/s2s-postback-placeholders.html
  // - {status:mapping} / {status:lead=0 sale=1}：状态字典映射，无映射回落原状态
  // - {revenue:USD,2}：小数位格式化（币种不换汇——无汇率源，#346 口径 [design-decision-needed]）
  // - {revenue:70%}：百分比 = revenue×70%
  // - {unix_timestamp} / {conversion_time:Y-m-d H:i:s,TZ}：时间宏（conversion created_at）
  describe("#348 macro extension", () => {
    const rec: ConversionRecord = {
      ...mockRec,
      status: "sale",
      revenue: 100.5,
      createdAt: "2026-11-15T07:08:09.000Z",
    };
    const postback = (value: string): CampaignEntity => ({
      id: "camp_789",
      s2s_postbacks: JSON.stringify([{ name: "pb", value, method: "GET" }]),
    });
    const sourceWithMapping = (mapping?: string): SourceEntity => ({ id: "source_jkl", s2s_status_mapping: mapping });

    it("resolves {status:mapping} from the Source status mapping config", () => {
      const source = sourceWithMapping('{"sale":"converted","lead":"pending"}');
      const reqs = buildPostbackRequests(rec, postback("https://a.com/pb?st={status:mapping}"), source, null);
      expect(reqs[0].url).toBe("https://a.com/pb?st=converted");
    });

    it("falls back to the original status without mapping config or a matching key", () => {
      const template = "https://a.com/pb?st={status:mapping}";
      expect(buildPostbackRequests(rec, postback(template), null, null)[0].url).toBe("https://a.com/pb?st=sale");
      expect(buildPostbackRequests(rec, postback(template), sourceWithMapping('{"lead":"pending"}'), null)[0].url).toBe(
        "https://a.com/pb?st=sale",
      );
      expect(buildPostbackRequests(rec, postback(template), sourceWithMapping("{bad json"), null)[0].url).toBe(
        "https://a.com/pb?st=sale",
      );
    });

    it("resolves the Keitaro inline mapping syntax {status:lead=0 sale=1}", () => {
      const template = "https://a.com/pb?st={status:lead=0 sale=1}";
      expect(buildPostbackRequests(rec, postback(template), null, null)[0].url).toBe("https://a.com/pb?st=1");
      expect(buildPostbackRequests({ ...rec, status: "lead" }, postback(template), null, null)[0].url).toBe(
        "https://a.com/pb?st=0",
      );
      // 未命中映射键回落原状态；内联映射不依赖 Source 配置
      expect(buildPostbackRequests({ ...rec, status: "deposit" }, postback(template), null, null)[0].url).toBe(
        "https://a.com/pb?st=deposit",
      );
    });

    it("formats {revenue:USD,2} with fixed decimals and keeps negative semantics", () => {
      expect(buildPostbackRequests(rec, postback("https://a.com/pb?r={revenue:USD,2}"), null, null)[0].url).toBe(
        "https://a.com/pb?r=100.50",
      );
      expect(
        buildPostbackRequests(
          { ...rec, revenue: -12.34 },
          postback("https://a.com/pb?r={revenue:USD,2}"),
          null,
          null,
        )[0].url,
      ).toBe("https://a.com/pb?r=-12.34");
      expect(buildPostbackRequests(rec, postback("https://a.com/pb?r={revenue:USD,0}"), null, null)[0].url).toBe(
        "https://a.com/pb?r=101",
      );
      // 小数位超界收敛到 6 位（100.5 → toFixed(6)）
      expect(buildPostbackRequests(rec, postback("https://a.com/pb?r={revenue:USD,9}"), null, null)[0].url).toBe(
        "https://a.com/pb?r=100.500000",
      );
      expect(buildPostbackRequests(rec, postback("https://a.com/pb?r={revenue:abc}"), null, null)[0].url).toBe(
        "https://a.com/pb?r=100.5",
      );
      expect(
        buildPostbackRequests(
          { ...rec, revenue: undefined },
          postback("https://a.com/pb?r={revenue:USD,2}"),
          null,
          null,
        )[0].url,
      ).toBe("https://a.com/pb?r=");
    });

    it("computes {revenue:70%} as revenue times the percent", () => {
      expect(buildPostbackRequests(rec, postback("https://a.com/pb?r={revenue:70%}"), null, null)[0].url).toBe(
        "https://a.com/pb?r=70.35",
      );
      expect(
        buildPostbackRequests({ ...rec, revenue: -10 }, postback("https://a.com/pb?r={revenue:50%}"), null, null)[0]
          .url,
      ).toBe("https://a.com/pb?r=-5.00");
    });

    it("resolves {unix_timestamp} from the conversion createdAt in whole seconds", () => {
      const expected = String(Math.floor(Date.parse("2026-11-15T07:08:09.000Z") / 1000));
      expect(buildPostbackRequests(rec, postback("https://a.com/pb?ts={unix_timestamp}"), null, null)[0].url).toBe(
        `https://a.com/pb?ts=${expected}`,
      );
      expect(
        buildPostbackRequests(
          { ...rec, createdAt: undefined },
          postback("https://a.com/pb?ts={unix_timestamp}"),
          null,
          null,
        )[0].url,
      ).toBe("https://a.com/pb?ts=");
    });

    it("formats {conversion_time:format,timezone} with the Keitaro token subset", () => {
      const template = "https://a.com/pb?t={conversion_time:Y-m-d H:i:s,UTC}";
      expect(buildPostbackRequests(rec, postback(template), null, null)[0].url).toBe(
        "https://a.com/pb?t=2026-11-15%2007%3A08%3A09",
      );
      expect(
        buildPostbackRequests(
          rec,
          postback("https://a.com/pb?t={conversion_time:Y-m-d H:i:s,Asia/Shanghai}"),
          null,
          null,
        )[0].url,
      ).toBe("https://a.com/pb?t=2026-11-15%2015%3A08%3A09");
      // 无参数默认 Y-m-d H:i:s + UTC；非法时区回落 UTC；缺失 createdAt 回落空串
      expect(buildPostbackRequests(rec, postback("https://a.com/pb?t={conversion_time}"), null, null)[0].url).toBe(
        "https://a.com/pb?t=2026-11-15%2007%3A08%3A09",
      );
      expect(
        buildPostbackRequests(
          rec,
          postback("https://a.com/pb?t={conversion_time:Y-m-d H:i:s,Mars/Olympus}"),
          null,
          null,
        )[0].url,
      ).toBe("https://a.com/pb?t=2026-11-15%2007%3A08%3A09");
      expect(
        buildPostbackRequests(
          { ...rec, createdAt: undefined },
          postback("https://a.com/pb?t={conversion_time}"),
          null,
          null,
        )[0].url,
      ).toBe("https://a.com/pb?t=");
    });

    it("keeps the single-encoding contract: template values are encoded once, param values via URLSearchParams", () => {
      const reqs = buildPostbackRequests(
        { ...rec, status: "sale", conversionId: "conv 1&2" },
        postback("https://a.com/pb?c={conversion_id}&t={conversion_time:Y-m-d H:i:s,UTC}"),
        null,
        null,
      );
      expect(reqs[0].url).toBe("https://a.com/pb?c=conv%201%262&t=2026-11-15%2007%3A08%3A09");
    });

    it("resolves macros appended as params with URLSearchParams encoding", () => {
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([
          {
            name: "pb",
            value: "https://a.com/pb",
            method: "POST",
            params: [{ name: "st", value: "{status:mapping}" }],
          },
        ]),
      };
      const reqs = buildPostbackRequests(rec, campaign, sourceWithMapping('{"sale":"converted"}'), null);
      expect(reqs[0].body).toBe("st=converted");
    });

    it("accepts a postback row with all eight statuses including rebill", () => {
      const statuses = ["new", "sale", "lead", "rejected", "trash", "registration", "deposit", "rebill"];
      const campaign: CampaignEntity = {
        id: "camp_789",
        s2s_postbacks: JSON.stringify([{ name: "pb", value: "https://a.com/pb", statuses }]),
      };
      expect(buildPostbackRequests({ ...rec, status: "rebill" }, campaign, null, null)).toHaveLength(1);
      expect(buildPostbackRequests({ ...rec, status: "sale" }, campaign, null, null)).toHaveLength(1);
    });
  });

  describe("sendPostbackRequests", () => {
    it("delivers a valid GET whose appended parameters extend it beyond the template length limit", async () => {
      const postbacks = JSON.stringify([
        {
          name: "long-get",
          value: `https://partner.example/${"x".repeat(1900)}`,
          params: [{ name: "token", value: "a".repeat(200) }],
        },
      ]);
      expect(campaignSchema.shape.s2s_postbacks.safeParse(postbacks).success).toBe(true);
      const requests = buildPostbackRequests(mockRec, { id: "camp_789", s2s_postbacks: postbacks }, null);
      expect(requests).toHaveLength(1);
      expect(requests[0].url.length).toBeGreaterThan(2048);
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
      vi.stubGlobal("fetch", fetchMock);

      const results = await sendPostbackRequests(requests, 100);

      expect(fetchMock).toHaveBeenCalledExactlyOnceWith(
        requests[0].url,
        expect.objectContaining({ method: "GET", redirect: "manual" }),
      );
      expect(results).toMatchObject([{ status: 204, attempts: 1 }]);
    });

    it("retries a transient upstream failure and records the successful attempt", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      vi.stubGlobal("fetch", fetchMock);

      const results = await sendPostbackRequests([{ url: "https://affiliate.example/pb", method: "GET" }], 100);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(results[0]).toMatchObject({ status: 204, attempts: 2 });
      expect(fetchMock.mock.calls[0][1]).toMatchObject({ redirect: "manual" });
    });

    it("does not retry a permanent client error", async () => {
      const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 400 }));
      vi.stubGlobal("fetch", fetchMock);

      const results = await sendPostbackRequests([{ url: "https://affiliate.example/pb", method: "GET" }], 100);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(results[0]).toMatchObject({ status: 400, attempts: 1 });
    });

    it("retries a network failure within the bounded attempt limit", async () => {
      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new Error("connection reset"))
        .mockResolvedValueOnce(new Response(null, { status: 200 }));
      vi.stubGlobal("fetch", fetchMock);

      const results = await sendPostbackRequests([{ url: "https://affiliate.example/pb", method: "GET" }], 100);

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(results[0]).toMatchObject({ status: 200, attempts: 2 });
    });
  });
});
describe("postback deferred macros (external_id / sub_id_N)", () => {
  it("hasDeferredPostbackMacro detects both macro families", () => {
    expect(hasDeferredPostbackMacro("https://a.example?vid={external_id}")).toBe(true);
    expect(hasDeferredPostbackMacro("https://a.example?sid={sub_id_10}")).toBe(true);
    expect(hasDeferredPostbackMacro("https://a.example?t={conversion_id}")).toBe(false);
    expect(hasDeferredPostbackMacro("https://a.example?plain=1")).toBe(false);
  });

  it("resolves external_id and sub_id_N from click context with URL encoding", () => {
    const url =
      "https://ad.propellerads.com/conversion.php?aid=1&visitor_id={external_id}&sub={sub_id_1}&s9={sub_id_9}";
    const ctx = { externalId: "$1153683374880331661", subIds: ["zone-1", "", "x", "", "", "", "", "", "y z", ""] };
    const r = resolvePostbackDeferredMacros(url, ctx);
    expect(r.unresolved).toEqual([]);
    expect(r.url).toBe(
      "https://ad.propellerads.com/conversion.php?aid=1&visitor_id=%241153683374880331661&sub=zone-1&s9=y%20z",
    );
  });

  it("leaves missing/empty values unresolved instead of substituting blanks", () => {
    const url = "https://a.example?vid={external_id}&sub={sub_id_2}";
    const r = resolvePostbackDeferredMacros(url, { externalId: "$1", subIds: ["a", ""] });
    expect(r.unresolved).toEqual(["{sub_id_2}"]);
    expect(r.url).toBe("https://a.example?vid=%241&sub={sub_id_2}");
    expect(resolvePostbackDeferredMacros("{external_id}", {}).unresolved).toEqual(["{external_id}"]);
  });

  it("findUnknownPostbackMacros ignores base and deferred macros, flags the rest", () => {
    const url =
      "https://a.example?c={click_id}&e={external_id}&t={tid}&_t={_status}&u={unknown_macro}&r={revenue:USD,2}";
    expect(findUnknownPostbackMacros(url)).toEqual(["{unknown_macro}"]);
    expect(findUnknownPostbackMacros("https://a.example?c={conversion_id}&t={tid}&rc={_click_id}")).toEqual([]);
  });

  describe("P1-j / F6: {tid}, {_raw} unescaped prefix, and {revenue:currency,percent}", () => {
    const rec: ConversionRecord = {
      conversionId: "conv+1&2=3",
      clickId: "click+4&5",
      campaignId: "camp_789",
      offerId: "offer_abc",
      flowId: "flow_def",
      landingId: "land_ghi",
      sourceId: "source_jkl",
      revenue: 100,
      payout: 50.25,
      cost: 10.1,
      currency: "USD",
      isUnique: true,
      status: "sale",
    };
    const postback = (value: string): CampaignEntity => ({
      id: "camp_789",
      s2s_postbacks: JSON.stringify([{ name: "pb", value, method: "GET" }]),
    });

    it("resolves {tid} identically to {conversion_id} and supports {_tid} / {_status} / {_click_id} raw unescaped prefix", () => {
      const reqs = buildPostbackRequests(
        rec,
        postback(
          "https://a.com/pb?tid={tid}&raw_tid={_tid}&raw_click={_click_id}&enc_click={click_id}&raw_st={_status:sale=s+1}",
        ),
        null,
        null,
      );
      expect(reqs[0].url).toBe(
        "https://a.com/pb?tid=conv%2B1%262%3D3&raw_tid=conv+1&2=3&raw_click=click+4&5&enc_click=click%2B4%265&raw_st=sale",
      );
    });

    it("passes raw value without encodeURIComponent for {_raw_macro} in template and preserves raw in params", () => {
      const reqs = buildPostbackRequests(
        { ...rec, status: "sale" },
        postback("https://a.com/pb?c={_conversion_id}&s={_status:sale=ok:1}"),
        null,
        null,
      );
      expect(reqs[0].url).toBe("https://a.com/pb?c=conv+1&2=3&s=ok:1");
    });

    it("computes {revenue:USD,70} as revenue * 0.70 (Keitaro percent semantics) while keeping {revenue:USD,2} decimal compatibility", () => {
      // {revenue:USD,70} -> 100 * 0.7 = 70.00
      expect(buildPostbackRequests(rec, postback("https://a.com/pb?r={revenue:USD,70}"), null, null)[0].url).toBe(
        "https://a.com/pb?r=70.00",
      );
      // {revenue:EUR,25} -> 100 * 0.25 = 25.00
      expect(buildPostbackRequests(rec, postback("https://a.com/pb?r={revenue:EUR,25}"), null, null)[0].url).toBe(
        "https://a.com/pb?r=25.00",
      );
      // {revenue:USD,100} -> 100 * 1.00 = 100.00
      expect(buildPostbackRequests(rec, postback("https://a.com/pb?r={revenue:USD,100}"), null, null)[0].url).toBe(
        "https://a.com/pb?r=100.00",
      );
      // {revenue:USD,2} -> legacy 2 decimal places compatibility (100.5 -> 100.50)
      expect(
        buildPostbackRequests({ ...rec, revenue: 100.5 }, postback("https://a.com/pb?r={revenue:USD,2}"), null, null)[0]
          .url,
      ).toBe("https://a.com/pb?r=100.50");
      // {revenue:70%} -> still works
      expect(
        buildPostbackRequests({ ...rec, revenue: 100.5 }, postback("https://a.com/pb?r={revenue:70%}"), null, null)[0]
          .url,
      ).toBe("https://a.com/pb?r=70.35");
    });
  });
});
