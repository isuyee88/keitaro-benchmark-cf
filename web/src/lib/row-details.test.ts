// #287 行详情映射纯函数单测：三态判定、十槽 Sub ID、IP/ASN、UA 等边界。
import { describe, expect, it } from "vitest";
import { clickDetailSections, conversionDetailSections, type DetailField } from "./row-details";
import type { ClickRow } from "./clicks";
import type { ConversionRow } from "./conversions";

const findField = (fields: DetailField[], key: string): DetailField => {
  const field = fields.find((f) => f.key === key);
  if (!field) throw new Error(`field ${key} missing`);
  return field;
};
const flat = (sections: ReturnType<typeof clickDetailSections>) => sections.flatMap((s) => s.fields);

const fullClick: ClickRow = {
  clickId: "clk-1",
  ts: "2026-11-10 00:10:01",
  campaignId: "cmp-1",
  offerId: "off-1",
  flowId: null,
  landingId: null,
  sourceId: "src-1",
  subId: null,
  country: "US",
  device: "Desktop",
  os: "Windows",
  browser: "Chrome",
  isBot: false,
  isUnique: true,
  cost: 0.25,
  referrer: "https://google.com/",
  requestContext: {
    ip: "203.0.113.7",
    asn: 13335,
    asOrganization: "Cloudflare, Inc.",
    city: "Austin",
    region: "Texas",
  },
  context: { userAgent: "UA/1.0", searchEngine: "Google" },
  subIds: ["s1", "", "s3"],
};

describe("#287 clickDetailSections", () => {
  it("value 态展示原始值（IP/ASN/AS org/UA）", () => {
    const fields = flat(clickDetailSections(fullClick));
    expect(findField(fields, "ip")).toMatchObject({ state: "value", value: "203.0.113.7" });
    expect(findField(fields, "asn")).toMatchObject({ state: "value", value: "13335" });
    expect(findField(fields, "asOrganization")).toMatchObject({ state: "value", value: "Cloudflare, Inc." });
    expect(findField(fields, "userAgent")).toMatchObject({ state: "value", value: "UA/1.0" });
  });

  it("十槽 Sub ID：空槽=empty，超出数组长度也=empty，不伪造", () => {
    const fields = flat(clickDetailSections(fullClick));
    expect(findField(fields, "subId1")).toMatchObject({ state: "value", value: "s1" });
    expect(findField(fields, "subId2")).toMatchObject({ state: "empty", value: "—" });
    expect(findField(fields, "subId3")).toMatchObject({ state: "value", value: "s3" });
    expect(findField(fields, "subId4")).toMatchObject({ state: "empty", value: "—" });
    expect(findField(fields, "subId10")).toMatchObject({ state: "empty", value: "—" });
  });

  it("无 requestContext 的行：上下文字段 empty，不回退伪造", () => {
    const minimal: ClickRow = { ...fullClick, requestContext: undefined, context: undefined, subIds: undefined };
    const fields = flat(clickDetailSections(minimal));
    expect(findField(fields, "ip")).toMatchObject({ state: "empty", value: "—" });
    expect(findField(fields, "userAgent")).toMatchObject({ state: "empty", value: "—" });
    expect(findField(fields, "subId1")).toMatchObject({ state: "empty", value: "—" });
  });

  it("不可用列（networkId/connection，目录 missing）固定 unavailable", () => {
    const fields = flat(clickDetailSections(fullClick));
    expect(findField(fields, "networkId")).toMatchObject({ state: "unavailable", value: "Not available" });
    expect(findField(fields, "connection")).toMatchObject({ state: "unavailable", value: "Not available" });
  });

  it("布尔斯与数值边界：NaN 成本视为 empty", () => {
    const fields = flat(clickDetailSections({ ...fullClick, cost: Number.NaN }));
    expect(findField(fields, "cost")).toMatchObject({ state: "empty", value: "—" });
    expect(findField(fields, "isBot")).toMatchObject({ state: "value", value: "No" });
  });
});

describe("#287 conversionDetailSections", () => {
  const base: ConversionRow = {
    id: 1,
    conversionId: "cnv-1",
    clickId: "clk-1",
    campaignId: "cmp-1",
    offerId: "off-1",
    flowId: null,
    landingId: null,
    sourceId: null,
    status: "approved",
    conversionType: "sale",
    statusRaw: "sale",
    revenue: 12.5,
    payout: 5,
    cost: 1,
    currency: "USD",
    isUnique: true,
    createdAt: "2026-11-10 00:11:00",
    attributed: true,
  };

  it("contextState=pending：上下文字段 pending，显示 Pending", () => {
    const fields = flat(conversionDetailSections({ ...base, contextState: "pending" }));
    expect(findField(fields, "ip")).toMatchObject({ state: "pending", value: "Pending" });
    expect(findField(fields, "subId1")).toMatchObject({ state: "pending", value: "Pending" });
    expect(findField(fields, "country")).toMatchObject({ state: "pending", value: "Pending" });
  });

  it("captured：上下文来自 clickDimensions/requestContext 原始值", () => {
    const fields = flat(
      conversionDetailSections({
        ...base,
        contextState: "captured",
        contextCapturedAt: "2026-11-10 01:59:59",
        requestContext: { ip: "198.51.100.9", asn: 3320 },
        clickDimensions: { country: "DE", device: "Mobile", isBot: true },
        subIds: ["a"],
      }),
    );
    expect(findField(fields, "ip")).toMatchObject({ state: "value", value: "198.51.100.9" });
    expect(findField(fields, "asn")).toMatchObject({ state: "value", value: "3320" });
    expect(findField(fields, "country")).toMatchObject({ state: "value", value: "DE" });
    expect(findField(fields, "isBot")).toMatchObject({ state: "value", value: "Yes" });
    expect(findField(fields, "subId1")).toMatchObject({ state: "value", value: "a" });
    expect(findField(fields, "subId2")).toMatchObject({ state: "empty", value: "—" });
  });

  it("captured 但字段缺失：empty；contextCapturedAt 缺失同理", () => {
    const fields = flat(conversionDetailSections({ ...base, contextState: "captured" }));
    expect(findField(fields, "ip")).toMatchObject({ state: "empty", value: "—" });
    expect(findField(fields, "contextCapturedAt")).toMatchObject({ state: "empty", value: "—" });
  });

  it("其他非 captured 状态（legacy_unknown 等）：上下文不可用", () => {
    const fields = flat(conversionDetailSections({ ...base, contextState: "legacy_unknown" }));
    expect(findField(fields, "ip")).toMatchObject({ state: "unavailable", value: "Not available" });
  });

  it("金额带货币展示；无 currency 回退 USD", () => {
    const fields = flat(conversionDetailSections(base));
    expect(findField(fields, "revenue")).toMatchObject({ state: "value", value: "12.50 USD" });
    expect(findField(fields, "payout")).toMatchObject({ state: "value", value: "5.00 USD" });
  });
});
