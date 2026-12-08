// phase1-productivity.test.ts —— Phase 1 生产力改进单测：
// 1) Source S2S min_payout 门槛过滤（微转化不回传，防止误导 SSP 算法）；
// 2) Landing 别名 & A/B 变体访问自动上报 CLICK_AE（含 landingId / subIds[4]=variant）。
import { describe, expect, it, vi } from "vitest";

import { buildPostbackRequests } from "./postback-outbound";
import { deliverLandingByAlias, type LandingAliasRow } from "./landing-alias";
import type { Env } from "../types";

describe("Source s2s_min_payout 门槛过滤", () => {
  const sourceBase = {
    id: "198",
    s2s_postback: "https://ssp.example/pb?click={subid}&payout={payout}",
    s2s_statuses: null,
    s2s_status_mapping: null,
  };

  it("转化金额低于 s2s_min_payout 时跳过出站 S2S", () => {
    const reqs = buildPostbackRequests(
      { conversionId: "cv1", clickId: "clk1", revenue: 0.0004, payout: 0, status: "sale" },
      null,
      { ...sourceBase, s2s_min_payout: 0.05 },
    );
    expect(reqs).toEqual([]);
  });

  it("转化金额达到或超过 s2s_min_payout，或门槛为 0 时正常发送 S2S", () => {
    const req1 = buildPostbackRequests(
      { conversionId: "cv2", clickId: "clk2", revenue: 0.2, payout: 0, status: "sale" },
      null,
      { ...sourceBase, s2s_min_payout: 0.05 },
    );
    expect(req1).toHaveLength(1);

    const req2 = buildPostbackRequests(
      { conversionId: "cv3", clickId: "clk3", revenue: 0.0002, payout: 0, status: "sale" },
      null,
      { ...sourceBase, s2s_min_payout: 0 },
    );
    expect(req2).toHaveLength(1);
  });
});

describe("Landing 别名 & A/B 变体写入 CLICK_AE", () => {
  it("deliverLandingByAlias 命中规则变体时写入 CLICK_AE 并记录 variant 与 sub_id_1", async () => {
    const writeDataPoint = vi.fn();
    const row: LandingAliasRow = {
      id: 77,
      campaign_id: "61",
      name: "AliasAE",
      type: "local",
      html: "<h1>Default</h1>",
      url: null,
      redirect_type: "302",
      action_type: null,
      action_payload: null,
      domain_id: "1",
      alias: "promo",
      state: "active",
      routing_rules: JSON.stringify([
        {
          id: "r1",
          name: "PH Rule",
          enabled: true,
          filters: "",
          variants: [{ id: "vA", name: "Page A", weight: 100, type: "local", html: "<h1>Page A</h1>" }],
        },
      ]),
    };

    const req = new Request("https://diy.isuyee.com/promo?sub_id_1=zone999&source=198", {
      headers: { "cf-ipcountry": "PH", "user-agent": "Mozilla/5.0" },
    });
    const res = await deliverLandingByAlias({ CLICK_AE: { writeDataPoint } } as unknown as Env, row, req, 0.2);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("<h1>Page A</h1>");
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    const pt = writeDataPoint.mock.calls[0][0];
    expect(pt.indexes).toEqual(["61"]);
    expect(pt.blobs[3]).toBe("77"); // b4 = landingId
    expect(pt.blobs[12]).toBe("zone999"); // b13 = subId
    expect(pt.blobs[13]).toBe("zone999"); // b14 = subId1
    expect(pt.blobs[17]).toBe("Page A"); // b18 = subId5 (variantName)
  });
});
