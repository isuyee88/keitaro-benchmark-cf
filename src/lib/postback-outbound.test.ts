// postback-outbound.test.ts —— 出站引擎单测（#137 PR-1）
// 测试范围：占位符替换/优先级决策/statuses 匹配/offer_parameters 消费
import { afterEach, describe, it, expect, vi } from "vitest";
import { buildPostbackRequests, sendPostbackRequests } from "./postback-outbound";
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

    // #295：source 列级 Send only statuses——语义与 campaign 行级 statuses 一致
    // （空=全发，非空=大小写不敏感精确匹配）。
    it("#295 source statuses: rec.status 不在 statuses 内不产生请求", () => {
      const source: SourceEntity = {
        id: "source_jkl",
        s2s_postback: "https://source.com/pb",
        s2s_postback_statuses: JSON.stringify(["sale"]),
      };

      expect(buildPostbackRequests({ ...mockRec, status: "lead" }, null, source, null)).toEqual([]);
    });

    it("#295 source statuses: rec.status 在 statuses 内发送", () => {
      const source: SourceEntity = {
        id: "source_jkl",
        s2s_postback: "https://source.com/pb",
        s2s_postback_statuses: JSON.stringify(["sale"]),
      };

      const reqs = buildPostbackRequests({ ...mockRec, status: "sale" }, null, source, null);

      expect(reqs).toHaveLength(1);
      expect(reqs[0]).toMatchObject({
        url: "https://source.com/pb",
        method: "GET",
        entityType: "source_id",
        entityId: "source_jkl",
      });
    });

    it("#295 source statuses: 空数组/undefined=全发", () => {
      for (const statuses of ["[]", undefined]) {
        const source: SourceEntity = {
          id: "source_jkl",
          s2s_postback: "https://source.com/pb",
          s2s_postback_statuses: statuses,
        };

        expect(buildPostbackRequests({ ...mockRec, status: "lead" }, null, source, null)).toHaveLength(1);
      }
    });

    it("#295 source statuses: 大小写不敏感", () => {
      const source: SourceEntity = {
        id: "source_jkl",
        s2s_postback: "https://source.com/pb",
        s2s_postback_statuses: JSON.stringify(["SALE"]),
      };

      expect(buildPostbackRequests({ ...mockRec, status: "sale" }, null, source, null)).toHaveLength(1);
    });

    // #295 列级非法值（非 JSON/非数组/超 7 项/非字符串项）按 undefined=全发处理：
    // campaign 行级非法是丢弃该行（该出站目标消失）；source 是整列单条配置，
    // 没有「丢弃行」的中间态，且存量行为就是无过滤全发——脏值只可能来自绕过
    // schema 校验的直写 DB，回退全发保持旧行为，不静默掐断已配置的回传。
    it.each([
      "{invalid json",
      '{"sale":true}',
      JSON.stringify(["sale", "lead", "rejected", "trash", "registration", "deposit", "new", "sale"]),
      JSON.stringify(["sale", 1]),
    ])("#295 source statuses: 非法值 %s 视为全发", (raw) => {
      const source: SourceEntity = {
        id: "source_jkl",
        s2s_postback: "https://source.com/pb",
        s2s_postback_statuses: raw,
      };

      expect(buildPostbackRequests({ ...mockRec, status: "lead" }, null, source, null)).toHaveLength(1);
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

  describe("sendPostbackRequests", () => {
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
