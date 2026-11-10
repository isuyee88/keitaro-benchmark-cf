import { describe, it, expect } from "vitest";
import { toFlowConfig } from "./flow-config";

// #101：toFlowConfig 三态收敛——真库行（is_default 0/1/2）、旧 KV boolean 快照、脏数据。
describe("toFlowConfig isDefault 三态（#101）", () => {
  it("DB 行：0/1/2 直通", () => {
    expect(toFlowConfig({ id: "1", is_default: 0 }).isDefault).toBe(0);
    expect(toFlowConfig({ id: "1", is_default: 1 }).isDefault).toBe(1);
    expect(toFlowConfig({ id: "1", is_default: 2 }).isDefault).toBe(2);
  });

  it("旧 KV 快照 boolean：true→1（Default），false→0（Regular），行为与旧决策一致", () => {
    expect(toFlowConfig({ id: "1", is_default: true }).isDefault).toBe(1);
    expect(toFlowConfig({ id: "1", is_default: false }).isDefault).toBe(0);
  });

  it("缺失/脏数据收敛为 0（不参与 Forced/Default 特殊语义）", () => {
    expect(toFlowConfig({ id: "1" }).isDefault).toBe(0);
    expect(toFlowConfig({ id: "1", is_default: "9" }).isDefault).toBe(0);
    expect(toFlowConfig({ id: "1", is_default: null }).isDefault).toBe(0);
  });

  it("Forced 行全字段透传（点击决策消费）", () => {
    const fc = toFlowConfig({
      id: 7,
      campaign_id: "c1",
      offer_id: "o1",
      landing_id: "l1",
      is_default: 2,
      state: "active",
      filters: '{"country":["US"]}',
      weight: 50,
      position: 3,
    });
    expect(fc).toEqual({
      flowId: "7",
      campaignId: "c1",
      offerId: "o1",
      landingId: "l1",
      isDefault: 2,
      state: "active",
      filters: '{"country":["US"]}',
      weight: 50,
      position: 3,
      collectClicks: true, // #107：缺失按 1（采集）收敛
      directUrl: null, // #104-S2：缺失归一 null
      actionType: null, // #104-S3：缺失/界外归一 null
      actionPayload: null, // #104-S3：缺失归一 null
      offerSelection: "before_click", // #138：0030 列缺失按 before_click 收敛
      landingOfferMode: "paired",
      schemaRevision: "legacy",
      runtimeRevision: "legacy",
    });
  });
});

// #104-S2：direct_url 列映射——透传 + 空串/缺失/null 归一 null（点击侧按无 direct 处理）。
describe("toFlowConfig directUrl（#104-S2）", () => {
  it("direct_url 透传；空串/缺失/null 归一 null", () => {
    expect(toFlowConfig({ id: "1", direct_url: "https://d.example/x" }).directUrl).toBe("https://d.example/x");
    expect(toFlowConfig({ id: "1", direct_url: "" }).directUrl).toBeNull();
    expect(toFlowConfig({ id: "1" }).directUrl).toBeNull();
    expect(toFlowConfig({ id: "1", direct_url: null }).directUrl).toBeNull();
  });
});

describe("toFlowConfig draft mode safety (#242)", () => {
  it("defaults missing historical mode to paired and preserves unavailable modes for runtime rejection", () => {
    expect(toFlowConfig({ id: "1" }).landingOfferMode).toBe("paired");
    for (const mode of ["paired", "independent", "unknown", "", null]) {
      expect(toFlowConfig({ id: "1", landing_offer_mode: mode }).landingOfferMode).toBe(mode);
    }
  });
});

// #104-S3：action 列映射——合法 action_type 透传 + payload 透传；界外/缺失收敛 null（防御脏数据）。
describe("toFlowConfig action（#104-S3）", () => {
  it("合法 action_type/payload 透传；界外/缺失收敛 null", () => {
    expect(toFlowConfig({ id: "1", action_type: "show_html", action_payload: "<b>x</b>" }).actionType).toBe(
      "show_html",
    );
    expect(toFlowConfig({ id: "1", action_type: "do_nothing" }).actionType).toBe("do_nothing");
    expect(toFlowConfig({ id: "1", action_type: "bogus" }).actionType).toBeNull(); // 界外脏数据
    expect(toFlowConfig({ id: "1" }).actionType).toBeNull();
    expect(toFlowConfig({ id: "1" }).actionPayload).toBeNull();
    expect(toFlowConfig({ id: "1", action_type: null, action_payload: null }).actionPayload).toBeNull();
  });
});
