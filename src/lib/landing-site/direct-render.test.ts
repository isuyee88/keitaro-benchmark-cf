// direct-render.test.ts —— 落地页「直访入口」CTA 目标的纯函数契约（#1194 P0-4）。
//
// 背景：编辑器给出的 Access URL（`/lp/<alias>`、`<域名>/<alias>`、`/lp/site/<id>`）此前
// 直接吐出发布态的 `<a href="{offer}">` 字面量，访客点击跳到 `/当前路径/{offer}` → 零转化零归因。
// 直访 CTA 必须指向所属 Campaign 的公开点击入口 `/c/<campaignId>`，并原样带上入站 query。
// HTMLRewriter 的真实重写行为在 landing-site/direct-visit.workerd.test.ts 用真实 workerd 覆盖；
// 本文件只钉纯函数与不需要 DOM 解析的响应契约。
import { describe, expect, it } from "vitest";

import { directVisitCtaPath, normalizeDirectCampaignId, renderLandingForDirectVisit } from "./direct-render";

describe("normalizeDirectCampaignId", () => {
  it("只接受公开点击入口 /c/:id 认可的正整数 id", () => {
    expect(normalizeDirectCampaignId("1")).toBe("1");
    expect(normalizeDirectCampaignId(42)).toBe("42");
    expect(normalizeDirectCampaignId(" 7 ")).toBe("7");
    expect(normalizeDirectCampaignId(1)).toBe("1");
  });

  it("拒绝会让 /c/<id> 变成死链的形态（0/负数/小数/前导零/非数字）", () => {
    expect(normalizeDirectCampaignId("0")).toBeNull();
    expect(normalizeDirectCampaignId(0)).toBeNull();
    expect(normalizeDirectCampaignId("-1")).toBeNull();
    expect(normalizeDirectCampaignId("-1")).toBeNull();
    expect(normalizeDirectCampaignId("1.5")).toBeNull();
    expect(normalizeDirectCampaignId(1.5)).toBeNull();
    expect(normalizeDirectCampaignId("007")).toBeNull();
    expect(normalizeDirectCampaignId("abc")).toBeNull();
    expect(normalizeDirectCampaignId(" ")).toBeNull();
    expect(normalizeDirectCampaignId("promo")).toBeNull();
    expect(normalizeDirectCampaignId(Number.MAX_SAFE_INTEGER + 1)).toBeNull();
  });

  it("空值返回 null（未关联 Campaign）", () => {
    expect(normalizeDirectCampaignId(null)).toBeNull();
    expect(normalizeDirectCampaignId(undefined)).toBeNull();
    expect(normalizeDirectCampaignId("")).toBeNull();
  });
});

describe("directVisitCtaPath", () => {
  it("CTA 指向所属 Campaign 的点击入口，并原样保留入站 query", () => {
    expect(directVisitCtaPath("12", "?sub_id_1=zone9&source=42")).toBe("/c/12?sub_id_1=zone9&source=42");
    expect(directVisitCtaPath(12, "sub_id_1=zone9")).toBe("/c/12?sub_id_1=zone9");
  });

  it("没有 query 时不生成多余的 `?`", () => {
    expect(directVisitCtaPath("12", "")).toBe("/c/12");
    expect(directVisitCtaPath("12", "?")).toBe("/c/12");
    expect(directVisitCtaPath(12, null)).toBe("/c/12");
    expect(directVisitCtaPath(12, undefined)).toBe("/c/12");
  });

  it("没有可用 Campaign 时返回 null，而不是拼出破损链接", () => {
    expect(directVisitCtaPath(null, "?a=1")).toBeNull();
    expect(directVisitCtaPath("", "?a=1")).toBeNull();
    expect(directVisitCtaPath("campaign-x", "?a=1")).toBeNull();
  });
});

describe("renderLandingForDirectVisit", () => {
  it("无 CTA/宏可重写时原样返回 HTML，并保持 private,no-store / no-referrer / nosniff 响应头", async () => {
    const response = renderLandingForDirectVisit("<h1>Plain</h1>", {});
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("<h1>Plain</h1>");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-type")).toContain("text/html");
  });

  it("按解析到的 Offer 展开 Offer 宏（不需要 DOM 解析的文档）", async () => {
    const response = renderLandingForDirectVisit("<h1>{offer_name}</h1><p>{offer_value:payout}</p>", {
      offer: { offerName: "Best <Shoes>", offerValues: { payout: "5 & up" } },
    });
    expect(await response.text()).toBe("<h1>Best &lt;Shoes&gt;</h1><p>5 &amp; up</p>");
  });

  it("没有 Offer 上下文时保留未解析的 Offer 宏（不伪造值）", async () => {
    const response = renderLandingForDirectVisit("<h1>{offer_name}</h1>", {});
    expect(await response.text()).toBe("<h1>{offer_name}</h1>");
  });
});
