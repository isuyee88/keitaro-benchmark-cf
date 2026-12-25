import { expect, test, type Page } from "@playwright/test";
import { mockEntityApi, mockSettingsApi } from "./helpers";

// #1549 follow-up：Offer capacity 文案已双语化；本 spec 沿用英文锚点，固定 en-US。
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
});

const capacity = {
  offerId: "1",
  enabled: true,
  exhausted: true,
  timezone: "UTC",
  day: { localDate: "2026-11-10", used: 2, limit: 2, remaining: 0 },
  total: { used: 2, limit: 3, remaining: 1 },
};
async function setup(page: Page, unavailable = false) {
  await mockEntityApi(page);
  await mockSettingsApi(page);
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  let row: Record<string, unknown> = {
    id: "1",
    name: "Capacity Offer",
    url: "https://cap.example/",
    network_id: "1",
    country: '["US"]',
    status: "active",
    conversion_cap_enabled: 1,
    daily_cap: 2,
    total_cap: 3,
    conversion_timezone: "UTC",
    capacity: unavailable ? { status: "unavailable" } : { status: "available", value: capacity },
  };
  await page.route(/\/api\/admin\/offers(?:\?.*)?$/, (route) =>
    route.fulfill({ json: { ok: true, rows: [row], total: 1, limit: 250, offset: 0 } }),
  );
  await page.route("**/api/admin/offers/1", async (route) => {
    if (route.request().method() === "PUT") row = { ...row, ...route.request().postDataJSON() };
    return route.fulfill({ json: { ok: true, row } });
  });
  await page.route("**/api/admin/offers/1/capacity", (route) =>
    route.fulfill({
      status: unavailable ? 503 : 200,
      json: unavailable ? { ok: false, error: "Offer capacity unavailable" } : { ok: true, capacity },
    }),
  );
  await page.route("**/api/report/**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
  return () => row;
}

test("Offer list and editor show live remaining capacity and preserve a saved total cap", async ({ page }) => {
  const current = await setup(page);
  await page.goto("/offers");
  // #464 起 Capacity 是可选列（默认列要容纳 Group/Country/Aff. Network 且不横溢），
  // 这里走用户真实路径打开它，而不是假设默认开。
  await page.getByTestId("column-picker").click();
  await page.getByTestId("offers-column-option-capacity").check();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("offers-col-header-capacity")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "Capacity Offer" })).toContainText(
    "Exhausted · Day 0 / 2 left · Total 1 / 3 left",
  );
  await page.getByRole("link", { name: "Capacity Offer", exact: true }).click();
  await expect(page.getByRole("status", { name: "Offer capacity" })).toContainText("Exhausted");
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByLabel("Total cap", { exact: true }).fill("4");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => current().total_cap).toBe(4);
  // #1148 E3 起编辑保存后停留在编辑器；回列表再重开验证已保存的 total cap 回显。
  await page.getByTestId("app-sidebar").locator('a[href="/offers"]').click();
  await page.getByRole("link", { name: "Capacity Offer", exact: true }).click();
  await page.getByTestId("fullpage-entity-editor").getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByLabel("Total cap", { exact: true })).toHaveValue("4");
});

test("unavailable capacity is visible instead of zero or unlimited", async ({ page }) => {
  await setup(page, true);
  await page.goto("/offers");
  await page.getByTestId("column-picker").click();
  await page.getByTestId("offers-column-option-capacity").check();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("row").filter({ hasText: "Capacity Offer" })).toContainText("Unavailable");
  await page.getByRole("link", { name: "Capacity Offer", exact: true }).click();
  await expect(page.getByRole("status", { name: "Offer capacity" })).toContainText("Unavailable");
});
