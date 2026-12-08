// conversion-dimensions-block.test.ts —— 转化维度快照（0077）+ 全维度报表聚合 + Campaign 黑名单 sub_id_1/2/3 阻断单测。
import { describe, expect, it } from "vitest";

import { hasConversionMetrics } from "../../shared/report-capabilities";
import { matchBlockingRule, parseListRules } from "./list-rules";
import { groupedConversionQuery } from "./report-metrics";
import { createTestD1 } from "./testing/sqlite-d1";

describe("0077 conversion dimensions & full-dimension reporting", () => {
  it("hasConversionMetrics 开放 country/device/os/browser/subId1..5 组合维度", () => {
    expect(hasConversionMetrics(["subId1"])).toBe(true);
    expect(hasConversionMetrics(["country", "device", "subId3"])).toBe(true);
    expect(hasConversionMetrics(["campaignId", "subId1"], { country: "PH" })).toBe(true);
  });

  it("groupedConversionQuery 按 subId1 与 country 分组并正确聚合转化与收入", async () => {
    const db = await createTestD1();
    db.raw.exec(`
      INSERT INTO conversions(conversion_id, click_id, campaign_id, offer_id, status, conversion_type, revenue, payout, country, device, sub_id_1, sub_id_3, created_at)
      VALUES
        ('cv-1', 'c-1', '61', '143', 'approved', 'sale', 1.60, 0, 'US', 'desktop', '190609624', '1322451', '2026-12-08T03:00:00Z'),
        ('cv-2', 'c-2', '64', '144', 'approved', 'sale', 0.20, 0, 'PH', 'mobile', '10988344', '27891173', '2026-12-08T04:00:00Z');
    `);
    const q = groupedConversionQuery(["subId1", "country"], "2026-12-01T00:00:00Z");
    expect(q).not.toBeNull();
    const rows = db.raw.prepare(q!.sql).all(...q!.params) as Array<{
      d0: string;
      d1: string;
      conversions: number;
      revenue: number;
    }>;
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ d0: "190609624", d1: "US", conversions: 1, revenue: 1.6 }),
        expect.objectContaining({ d0: "10988344", d1: "PH", conversions: 1, revenue: 0.2 }),
      ]),
    );
  });
});

describe("list-rules 支持 sub_id_1 / sub_id_2 / sub_id_3 阻断高花费 0 转化 Zone ID", () => {
  it("parseListRules 与 matchBlockingRule 命中 sub_id_1 并放行其他 Zone ID", () => {
    const raw = JSON.stringify([
      { type: "sub_id_1", value: "194308525" },
      { type: "sub_id_3", value: "bad_pub" },
    ]);
    const blacklist = parseListRules(raw);
    expect(blacklist).toHaveLength(2);

    expect(
      matchBlockingRule(
        { listMode: "blacklist", blacklist, whitelist: [] },
        { ip: "1.2.3.4", country: "US", ua: "Mozilla", referrer: "", subId1: "194308525" },
      ),
    ).toEqual({ type: "sub_id_1", value: "194308525" });

    expect(
      matchBlockingRule(
        { listMode: "blacklist", blacklist, whitelist: [] },
        { ip: "1.2.3.4", country: "US", ua: "Mozilla", referrer: "", subId1: "190609624" },
      ),
    ).toBeNull();
  });
});
