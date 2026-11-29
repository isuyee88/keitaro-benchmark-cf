import { expect, test } from "@playwright/test";

import { mockEditorApi } from "./entity-editor-helpers";

// #615（D05）：Campaign Tracking 标签与实际产物对齐——两个入口产出同一稳定投放地址；
// 复制值与 API 返回完全相同；显式目标签名独立存在且产物不同。
// 遵循真实契约（src/routes/tracking-links.ts:185-186）：url = <请求 origin>/c/<token|campaignId>，
// 公共不带 token（路径段为 campaignId），signed 带 token（路径段为 token）——不用查询 token/固定 host 桩。

async function originOf(page: import("@playwright/test").Page): Promise<string> {
  return page.evaluate(() => location.origin);
}

test.describe("#615 Campaign Tracking 标签与产物一致", () => {
  async function openTracking(page: import("@playwright/test").Page) {
    const fixture = await mockEditorApi(page, {
      campaigns: [
        {
          id: "1",
          name: "Campaign One",
          state: "active",
          default_offer_id: "",
          default_source_id: "",
          domain_id: "d1",
        },
      ],
      offers: [{ id: "o1", name: "Offer One", state: "active" }],
      flows: [],
      sources: [],
      domains: [
        { id: "d1", hostname: "track.demo.example" },
        { id: "d2", hostname: "track2.demo.example" },
      ],
    });
    // 公共 vs 签名：按请求体是否带 targets 区分；URL 走真实契约（origin + /c/<token|campaignId>）。
    await page.route("**/api/admin/tracking-links", (route) => {
      const body = (route.request().postDataJSON() ?? {}) as { offerId?: string };
      const signed = Boolean(body.offerId);
      const origin = new URL(route.request().url()).origin;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          url: `${origin}/c/${signed ? "abc123" : "1"}`,
          token: signed ? "abc123" : null,
          campaignId: "1",
          offerId: String(body.offerId ?? ""),
          issuedAt: new Date().toISOString(),
        }),
      });
    });
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    await page.getByRole("button", { name: "Tracking", exact: true }).click();
    await expect(page.getByTestId("tracking-link-panel")).toBeVisible();
    return fixture;
  }

  test("稳定投放：标签为 Campaign tracking link，产物 = API 返回值（origin/c/campaignId）", async ({ page }) => {
    await openTracking(page);
    const origin = await originOf(page);
    await expect(page.getByTestId("tracking-method-js")).toHaveText("Campaign tracking link");
    await page.getByTestId("tracking-link-button").click();
    await expect(page.getByTestId("tracking-link-url")).toHaveValue(`${origin}/c/1`);
    await expect(page.getByTestId("tracking-link-panel")).toContainText("可直接复制用于广告投放");
  });

  test("For landing pages：同一稳定投放地址，复制值与 API 返回完全相同", async ({ page }) => {
    await openTracking(page);
    const origin = await originOf(page);
    await page.getByTestId("tracking-method-code").click();
    await expect(page.getByTestId("tracking-method-code")).toHaveText("For landing pages");
    await expect(page.getByTestId("tracking-link-panel")).toContainText("外部落地页");
    await expect(page.getByTestId("tracking-link-panel")).toContainText("已保存的 Campaign / Flow 配置");
    await page.getByTestId("tracking-link-button").click();
    await expect(page.getByTestId("tracking-link-url")).toHaveValue(`${origin}/c/1`);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (value: string) => sessionStorage.setItem("tracking-copied", value) },
      });
    });
    await page.getByTestId("tracking-copy-button").click();
    expect(await page.evaluate(() => sessionStorage.getItem("tracking-copied"))).toBe(`${origin}/c/1`);
  });

  test("两个入口反复切换仍产出同一 URL（显示与实际产物一致）", async ({ page }) => {
    await openTracking(page);
    const origin = await originOf(page);
    await page.getByTestId("tracking-link-button").click();
    await expect(page.getByTestId("tracking-link-url")).toHaveValue(`${origin}/c/1`);
    await page.getByTestId("tracking-method-code").click();
    await page.getByTestId("tracking-link-button").click();
    await expect(page.getByTestId("tracking-link-url")).toHaveValue(`${origin}/c/1`);
    await page.getByTestId("tracking-method-js").click();
    await page.getByTestId("tracking-link-button").click();
    await expect(page.getByTestId("tracking-link-url")).toHaveValue(`${origin}/c/1`);
  });

  test("显式目标签名：独立产物（路径 token /c/<token>）、复制值一致、与公共 URL 不同", async ({ page }) => {
    await openTracking(page);
    const origin = await originOf(page);
    const builder = page.getByTestId("outbound-tracking-builder");
    await builder.getByTestId("outbound-signed-mode").click();
    await builder.getByTestId("outbound-tracking-url").isVisible();
    await builder.locator("select").first().selectOption("o1");
    await builder.getByTestId("outbound-tracking-sign").click();
    await expect(builder.getByTestId("outbound-tracking-url")).toHaveValue(`${origin}/c/abc123`);
    await expect(builder.getByTestId("outbound-tracking-url")).not.toHaveValue(`${origin}/c/1`);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (value: string) => sessionStorage.setItem("outbound-copied", value) },
      });
    });
    await builder.getByTestId("outbound-tracking-copy").click();
    expect(await page.evaluate(() => sessionStorage.getItem("outbound-copied"))).toBe(`${origin}/c/abc123`);
    await expect(builder.getByTestId("outbound-tracking-expiry")).toBeVisible();
  });

  test("保存 Campaign（切换 Domain）后：General 修改保存→重开回读→Tracking 产物与复制值一致", async ({ page }) => {
    const fixture = await openTracking(page);
    const origin = await originOf(page);
    // Tracking tab 没有 Domain 字段：先切回 General 修改 domain_id 并保存（保存的 Campaign 数据）。
    // entityRef 的可见 label 走 i18n，可能不是 "Domain ID"——用稳定 testid 定位（#474/#621 同款实践）。
    await page.getByRole("button", { name: "General", exact: true }).click();
    const domainInput = page.getByTestId("field-campaigns-domain_id");
    await domainInput.click();
    await domainInput.fill("track2");
    await page
      .getByRole("option", { name: /track2\.demo\.example/ })
      .first()
      .click();
    await page.getByTestId("entity-form-submit").click();
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    expect(fixture.saveRequests).toHaveLength(1);
    expect(fixture.saveRequests[0]).toMatchObject({ method: "PUT", name: "campaigns", body: { domain_id: "d2" } });
    // 重开：General 回读保存值（domain 用于 readiness，不参与 URL）。
    await page.goto("/campaigns/1");
    await expect(page.getByTestId("campaign-editor")).toBeVisible();
    await expect(page.getByTestId("field-campaigns-domain_id")).toHaveValue("track2.demo.example");
    // 切 Tracking：产物走真实契约（origin/c/campaignId），复制值与 API 返回一致。
    await page.getByRole("button", { name: "Tracking", exact: true }).click();
    await page.getByTestId("tracking-link-button").click();
    await expect(page.getByTestId("tracking-link-url")).toHaveValue(`${origin}/c/1`);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: async (value: string) => sessionStorage.setItem("tracking-copied", value) },
      });
    });
    await page.getByTestId("tracking-copy-button").click();
    expect(await page.evaluate(() => sessionStorage.getItem("tracking-copied"))).toBe(`${origin}/c/1`);
  });
});
