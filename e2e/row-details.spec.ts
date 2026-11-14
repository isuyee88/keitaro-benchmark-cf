import { test, expect } from "@playwright/test";

// #287 行详情弹层（对标参考端 CL21/CV07）：Clicks/Conversions 行打开详情弹层，
// 区分 无数据(empty)/未采集(pending)/不可用(unavailable) 三态，关闭后查询状态不丢。

const clickFullRow = {
  clickId: "clk-full",
  ts: "2026-11-10 00:10:01",
  campaignId: "cmp-1",
  offerId: "off-1",
  flowId: "flw-1",
  landingId: "lp-1",
  sourceId: "src-1",
  subId: null,
  country: "US",
  device: "Desktop",
  os: "Windows",
  browser: "Chrome",
  isBot: false,
  isUnique: true,
  referrer: "https://google.com/",
  cost: 0.25,
  // requestContext/context 只含已采集字段：ip/asn/city 等在数据中真实存在
  requestContext: {
    ip: "203.0.113.7",
    asn: 13335,
    asOrganization: "Cloudflare, Inc.",
    city: "Austin",
    region: "Texas",
  },
  context: { userAgent: "Mozilla/5.0 e2e-agent", searchEngine: "Google" },
  subIds: ["s1", "", "s3"],
};

const clickMinimalRow = {
  clickId: "clk-min",
  ts: "2026-11-10 01:00:00",
  campaignId: "cmp-2",
  offerId: "off-2",
  flowId: null,
  landingId: null,
  sourceId: null,
  country: null,
  device: null,
  os: null,
  browser: null,
  isBot: false,
  isUnique: false,
};

const conversionPendingRow = {
  id: 1,
  conversionId: "cnv-pending",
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
  // 未采集：contextState=pending → 上下文字段不得伪造值
  contextState: "pending",
};

const conversionCapturedRow = {
  id: 2,
  conversionId: "cnv-captured",
  clickId: "clk-2",
  campaignId: "cmp-1",
  offerId: "off-1",
  flowId: "flw-2",
  landingId: null,
  sourceId: "src-1",
  status: "approved",
  conversionType: "sale",
  statusRaw: "sale",
  revenue: 3,
  payout: 1.5,
  cost: 0.5,
  currency: "USD",
  isUnique: false,
  createdAt: "2026-11-10 02:00:00",
  attributed: true,
  contextState: "captured",
  contextCapturedAt: "2026-11-10 01:59:59",
  requestContext: { ip: "198.51.100.9", asn: 3320, asOrganization: "Deutsche Telekom" },
  clickDimensions: { country: "DE", device: "Mobile" },
  subIds: ["a"],
};

async function mockAdminApis(page: import("@playwright/test").Page) {
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/admin/auth/me") return route.fulfill({ json: { ok: true, sub: "admin" } });
    if (path === "/api/runtime/currency") return route.fulfill({ json: { currency: "USD" } });
    if (path === "/api/branding") return route.fulfill({ json: { ok: true, branding: {} } });
    if (path === "/api/admin/clicks") {
      return route.fulfill({
        json: {
          ok: true,
          rows: [clickFullRow, clickMinimalRow],
          has_more: false,
          next_before: null,
          next_before_id: null,
        },
      });
    }
    if (path === "/api/admin/conversions") {
      return route.fulfill({
        json: {
          ok: true,
          rows: [conversionPendingRow, conversionCapturedRow],
          has_more: false,
          next_before: null,
          next_before_id: null,
        },
      });
    }
    return route.fulfill({ status: 500, json: { error: "Unexpected fixture API" } });
  });
}

test.describe("#287 row details dialog", () => {
  test("click log row opens details with three-state fields and preserves query", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("clicklog.columns.v2", JSON.stringify(["clickId", "ts", "ip"]));
    });
    await mockAdminApis(page);
    await page.goto("/reports/clicks?range=7d");
    const rows = page.getByTestId("click-table").locator("tbody tr");
    await expect(rows).toHaveCount(2);

    await rows.nth(0).getByRole("button", { name: "View click details" }).click();
    const dialog = page.getByRole("dialog", { name: "Click details" });
    await expect(dialog).toBeVisible();

    // 完整字段展示原始值
    await expect(dialog.getByTestId("detail-field-ip").locator("dd")).toHaveText("203.0.113.7");
    await expect(dialog.getByTestId("detail-field-ip")).toHaveAttribute("data-state", "value");
    await expect(dialog.getByTestId("detail-field-asn").locator("dd")).toHaveText("13335");
    await expect(dialog.getByTestId("detail-field-userAgent").locator("dd")).toHaveText("Mozilla/5.0 e2e-agent");
    await expect(dialog.getByTestId("detail-field-subId1").locator("dd")).toHaveText("s1");
    // 缺失（无数据）：字段已采集但值为空 → —，不得伪造
    await expect(dialog.getByTestId("detail-field-subId2")).toHaveAttribute("data-state", "empty");
    await expect(dialog.getByTestId("detail-field-subId2").locator("dd")).toHaveText("—");
    // 不可用：该列在可用性目录之外（未采集 schema）
    await expect(dialog.getByTestId("detail-field-networkId")).toHaveAttribute("data-state", "unavailable");
    await expect(dialog.getByTestId("detail-field-networkId").locator("dd")).toHaveText("Not available");

    // 最小行：采集范围内但值为空 → empty
    await dialog.getByRole("button", { name: "Close details" }).click();
    await expect(dialog).toBeHidden();
    await rows.nth(1).getByRole("button", { name: "View click details" }).click();
    await expect(page.getByRole("dialog", { name: "Click details" }).getByTestId("detail-field-ip")).toHaveAttribute(
      "data-state",
      "empty",
    );
    await expect(
      page.getByRole("dialog", { name: "Click details" }).getByTestId("detail-field-ip").locator("dd"),
    ).toHaveText("—");

    // Esc 关闭后 URL query 与表格数据不变
    const query = new URL(page.url()).search;
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name: "Click details" })).toBeHidden();
    expect(new URL(page.url()).search).toBe(query);
    await expect(page.getByTestId("click-table").locator("tbody tr")).toHaveCount(2);
  });

  test("conversion log row details distinguish pending context", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem("conversionlog.columns.v2", JSON.stringify(["conversionId", "createdAt", "contextState"]));
    });
    await mockAdminApis(page);
    await page.goto("/reports/conversions?range=7d");
    const rows = page.getByTestId("conversion-table").locator("tbody tr");
    await expect(rows).toHaveCount(2);

    await rows.nth(0).getByRole("button", { name: "View conversion details" }).click();
    const dialog = page.getByRole("dialog", { name: "Conversion details" });
    await expect(dialog).toBeVisible();
    // 未采集（contextState=pending）：上下文字段标记 pending，不显示伪造值
    await expect(dialog.getByTestId("detail-field-ip")).toHaveAttribute("data-state", "pending");
    await expect(dialog.getByTestId("detail-field-ip").locator("dd")).toHaveText("Pending");
    await expect(dialog.getByTestId("detail-field-subId1")).toHaveAttribute("data-state", "pending");

    await dialog.getByRole("button", { name: "Close details" }).click();
    await rows.nth(1).getByRole("button", { name: "View conversion details" }).click();
    const captured = page.getByRole("dialog", { name: "Conversion details" });
    await expect(captured.getByTestId("detail-field-ip").locator("dd")).toHaveText("198.51.100.9");
    await expect(captured.getByTestId("detail-field-ip")).toHaveAttribute("data-state", "value");
    await expect(captured.getByTestId("detail-field-subId1").locator("dd")).toHaveText("a");
    await expect(captured.getByTestId("detail-field-subId2")).toHaveAttribute("data-state", "empty");

    const query = new URL(page.url()).search;
    await page.keyboard.press("Escape");
    await expect(captured).toBeHidden();
    expect(new URL(page.url()).search).toBe(query);
    await expect(page.getByTestId("conversion-table").locator("tbody tr")).toHaveCount(2);
  });
});
