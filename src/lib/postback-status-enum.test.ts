// postback-status-enum.test.ts —— #348：状态枚举补 rebill（A1 差异表 #21，七→八项）。
// Keitaro 口径：基础 lead/sale/rejected + registration/deposit/trash + rebill（rebill 为独立
// 转化/指标，docs.keitaro.io postback.html Conversion Types；OpenAPI metrics 含 rebills）。
// 我方保留 new（存量数据兼容，去 new 属另一决策），补 rebill。
import { describe, expect, it } from "vitest";
import { POSTBACK_STATUSES, readSourcePostbackScope } from "../../shared/postback-statuses";
import { sourceSchema } from "./entities";
import { buildPostbackRequests, type SourceEntity } from "./postback-outbound";

describe("POSTBACK_STATUSES rebill", () => {
  it("contains exactly eight statuses including rebill", () => {
    expect(POSTBACK_STATUSES).toEqual([
      "new",
      "sale",
      "lead",
      "rejected",
      "trash",
      "registration",
      "deposit",
      "rebill",
    ]);
  });

  it("accepts rebill in a Source scope and in postback row statuses", () => {
    expect(readSourcePostbackScope('["rebill"]')).toEqual({ ok: true, statuses: ["rebill"] });
    expect(sourceSchema.safeParse({ name: "Source", s2s_statuses: '["rebill"]' }).success).toBe(true);
  });

  it("delivers conversions whose status is rebill when the scope selects it", () => {
    const source: SourceEntity = {
      id: "7",
      s2s_postback: "https://source.example/pb?status={status}",
      s2s_statuses: '["rebill"]',
    };
    expect(buildPostbackRequests({ conversionId: "c1", clickId: "k1", status: "rebill" }, null, source)).toHaveLength(
      1,
    );
    expect(buildPostbackRequests({ conversionId: "c1", clickId: "k1", status: "sale" }, null, source)).toEqual([]);
  });
});
