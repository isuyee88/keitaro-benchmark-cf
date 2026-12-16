// object-count-availability.spec.ts —— #620 关联计数可用性（Mantine 模式）：真实0 与 未知 不混淆、
// 提供可识别 helper 文案（tooltip+文本）、恢复（点击 Refresh 触发新 GET）后回到数值。计数协议未改。
import { test, expect, type Page } from "@playwright/test";

import { defaultVisibleColumns } from "../web/src/lib/entity-ui";
import { mockBrandingApi, mockDashboardApi, mockSettingsApi } from "./helpers";

const LANDING_ROWS = [
  { id: "1", name: "Known Landing", state: "active", offer_count: 3, updated_at: "2026-11-29T00:00:00Z" },
  { id: "2", name: "Zero Landing", state: "active", offer_count: 0, updated_at: "2026-11-29T00:00:00Z" },
  {
    id: "3",
    name: "Unknown Landing",
    state: "active",
    offer_count_status: "unavailable",
    updated_at: "2026-11-29T00:00:00Z",
  },
];
const DOMAIN_ROWS = [
  {
    id: "1",
    hostname: "count-a.example",
    check_status: "unverified",
    campaigns_count: 5,
    updated_at: "2026-11-29T00:00:00Z",
  },
  {
    id: "2",
    hostname: "count-b.example",
    check_status: "unverified",
    campaigns_count_status: "unavailable",
    updated_at: "2026-11-29T00:00:00Z",
  },
  {
    id: "3",
    hostname: "count-c.example",
    check_status: "unverified",
    campaigns_count: 0,
    updated_at: "2026-11-29T00:00:00Z",
  },
];

async function mantineSetup(
  page: Page,
  entity: "landings" | "domains",
  rows: Array<Record<string, unknown>>,
  countKey: "offer_count" | "campaigns_count",
  recoveredId: string,
) {
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  // 列表页首屏还会读取分组（分组列/筛选）与进度指标；缺桩 401 会清 token 跳登录。
  await page.route("**/api/admin/groups?**", (route) =>
    route.fulfill({ json: { ok: true, rows: [], total: 0, limit: 250, offset: 0 } }),
  );
  await page.route("**/api/report/progression/**", (route) => route.fulfill({ json: { ok: true, rows: [] } }));
  await page.route("**/api/rum", (route) => route.fulfill({ json: { ok: true } }));
  await page.addInitScript(
    ({ entity, visible }) => {
      localStorage.setItem(`${entity}.ui`, "mantine");
      localStorage.setItem(`entity.columns.${entity}.v1`, JSON.stringify({ order: [], visible, widths: {} }));
      localStorage.setItem("i18nextLng", "en-US");
    },
    { entity, visible: [...new Set([...defaultVisibleColumns(entity), countKey])] },
  );
  let requests = 0;
  let recovered = false;
  await page.route(`**/api/admin/${entity}?**`, async (route) => {
    requests += 1;
    // 恢复 fixture：清除 unavailable 标记，只更新目标行计数，其余行保持原值。
    const served = recovered
      ? rows.map((row) => (row.id === recoveredId ? { ...row, [countKey]: 7, [`${countKey}_status`]: undefined } : row))
      : rows;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, total: served.length, limit: 250, offset: 0, rows: served }),
    });
  });
  return {
    listRequests: () => requests,
    recover: () => {
      recovered = true;
    },
  };
}

function countColumn(page: Page, headerTestId: string) {
  return page.getByTestId(headerTestId).evaluate((header) => (header.closest("th") as HTMLTableCellElement).cellIndex);
}

const countCell = (page: Page, rowName: string, column: number) =>
  page
    .getByTestId("entity-table")
    .getByRole("row")
    .filter({ has: page.getByRole("link", { name: rowName, exact: true }) })
    .getByRole("cell")
    .nth(column);

test("#620 landings: positive, true 0, unavailable hint, recovery via Refresh to the exact value", async ({ page }) => {
  const { listRequests, recover } = await mantineSetup(page, "landings", LANDING_ROWS, "offer_count", "3");
  await page.goto("/landings");
  const table = page.getByTestId("entity-table");
  await expect(table).toContainText("Unknown Landing");
  const count = await countColumn(page, "landings-col-header-offer_count");

  // 未知：辅助文案点（不冒充 0）；真实 0/正值无该文案。
  const unknown = page.getByTestId("landings-count-unavailable-3");
  // MantineEntityList 现行可见文案为 "Count temporarily unavailable"（title 同文案）。
  await expect(unknown).toHaveText("Count temporarily unavailable");
  await expect(unknown).toHaveAttribute("title", "Count temporarily unavailable");
  await expect(page.getByTestId("landings-count-unavailable-2")).toHaveCount(0);
  await expect(page.getByTestId("landings-count-unavailable-1")).toHaveCount(0);
  await expect(countCell(page, "Known Landing", count)).toHaveText("3");
  await expect(countCell(page, "Zero Landing", count)).toHaveText("0");

  // 恢复：点击既有 Refresh → 新 GET → unavailable 清除、目标行更新（仅行 3 → 7），行 1/2 原值保持。
  const before = listRequests();
  recover();
  await page.getByTestId("landings-refresh").click();
  await expect.poll(listRequests).toBeGreaterThan(before);
  await expect(page.getByTestId("landings-count-unavailable-3")).toHaveCount(0);
  await expect(page.getByTestId("landings-count-unavailable-2")).toHaveCount(0);
  await expect(page.getByTestId("landings-count-unavailable-1")).toHaveCount(0);
  await expect(countCell(page, "Unknown Landing", count)).toHaveText("7");
  await expect(countCell(page, "Known Landing", count)).toHaveText("3");
  await expect(countCell(page, "Zero Landing", count)).toHaveText("0");
  expect(await table.textContent()).not.toContain("Count temporarily unavailable");
});

test("#620 domains: unavailable hint then recovery; campaigns_count 0/positive stay distinguishable", async ({
  page,
}) => {
  const { listRequests, recover } = await mantineSetup(page, "domains", DOMAIN_ROWS, "campaigns_count", "2");
  await page.goto("/domains");
  const table = page.getByTestId("entity-table");
  await expect(table).toContainText("count-b.example");
  const count = await countColumn(page, "domains-col-header-campaigns_count");
  const unknown = page.getByTestId("domains-count-unavailable-2");
  await expect(unknown).toHaveText("Count temporarily unavailable");
  await expect(unknown).toHaveAttribute("title", "Count temporarily unavailable");
  await expect(page.getByTestId("domains-count-unavailable-1")).toHaveCount(0);
  await expect(page.getByTestId("domains-count-unavailable-3")).toHaveCount(0);
  await expect(countCell(page, "count-a.example", count)).toHaveText("5");
  await expect(countCell(page, "count-c.example", count)).toHaveText("0");

  const before = listRequests();
  recover();
  await page.getByTestId("domains-refresh").click();
  await expect.poll(listRequests).toBeGreaterThan(before);
  await expect(page.getByTestId("domains-count-unavailable-2")).toHaveCount(0);
  await expect(countCell(page, "count-b.example", count)).toHaveText("7");
  await expect(countCell(page, "count-a.example", count)).toHaveText("5");
  await expect(countCell(page, "count-c.example", count)).toHaveText("0");
  expect(await table.textContent()).not.toContain("Count temporarily unavailable");
});
