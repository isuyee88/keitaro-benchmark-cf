import { test, expect, type Locator, type Page } from "@playwright/test";
import {
  mockArchiveApi,
  mockBrandingApi,
  mockDashboardApi,
  mockEntityApi,
  mockEntityFallbackLists,
  mockNotificationsApi,
  mockSettingsApi,
  seedLocale,
} from "./helpers";

// mobile.spec.ts — 移动端响应式验证（iPhone SE 视口）
test.describe("Mobile viewport (375×667)", () => {
  test.use({ viewport: { width: 375, height: 667 } });

  test.beforeEach(async ({ page }) => {
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await mockEntityApi(page);
  });

  test("sidebar hidden by default, toggle shows it", async ({ page }) => {
    await page.goto("/");
    const sidebar = page.getByTestId("app-sidebar");
    const toggle = page.getByRole("button", { name: "切换侧栏", exact: true });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar).toHaveAttribute("inert", "");

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(sidebar).not.toHaveAttribute("inert", "");
    await expect(sidebar).toHaveClass(/translate-x-0/);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(sidebar).toHaveAttribute("inert", "");
    await expect(sidebar).toHaveClass(/-translate-x-full/);
  });

  test("global search opens on mobile", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: "打开搜索", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "全局搜索" })).toBeFocused();
  });

  test("campaign list renders on mobile without page overflow", async ({ page }) => {
    await page.goto("/campaigns");
    await expect(page.getByTestId("object-list-campaigns")).toBeVisible();
    const table = page.getByTestId("campaigns-table");
    await expect(table).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });

  test("modal should be readable on mobile", async ({ page }) => {
    await page.goto("/settings/conversion-types");
    await page.waitForSelector('[data-testid="conversion-type-add"]', { timeout: 5000 });
    await page.click('[data-testid="conversion-type-add"]');

    // 弹窗应在视口内可见
    const modal = page.locator('[role="dialog"]');
    await expect(modal).toBeVisible();

    const box = await modal.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      // 弹窗宽度不应超过视口（375px）
      expect(box.width).toBeLessThanOrEqual(375);
    }
  });

  test("touch target size for primary buttons", async ({ page }) => {
    await page.goto("/");
    await page.click('[aria-label="切换侧栏"]');

    // 检查侧栏链接的触摸目标尺寸
    const firstLink = page.locator("aside a").first();
    const box = await firstLink.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      // 高度应 ≥40px（h-10 = 40px，接近 48px 推荐值）
      expect(box.height).toBeGreaterThanOrEqual(40);
    }
  });

  test("theme toggle button accessible on mobile", async ({ page }) => {
    await page.goto("/");
    const themeToggle = page.locator('[data-testid="theme-toggle"]');
    await expect(themeToggle).toBeVisible();

    const box = await themeToggle.boundingBox();
    expect(box).not.toBeNull();
    if (box) {
      // h-10 w-10 = 40×40px
      expect(box.width).toBeGreaterThanOrEqual(40);
      expect(box.height).toBeGreaterThanOrEqual(40);
    }
  });
});

test.describe("Tablet viewport (768×1024)", () => {
  test.use({ viewport: { width: 768, height: 1024 } });

  test.beforeEach(async ({ page }) => {
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await mockEntityApi(page);
  });

  test("sidebar visible by default on tablet", async ({ page }) => {
    await page.goto("/");
    const sidebar = page.locator("aside");
    // md: 断点（768px）侧栏默认显示
    await expect(sidebar).toBeVisible();
  });

  test("search visible on tablet", async ({ page }) => {
    await page.goto("/");
    const trigger = page.getByRole("button", { name: "打开搜索", exact: true });
    await expect(trigger).toBeVisible();
    await trigger.click();
    await expect(page.getByRole("dialog", { name: "全局搜索" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "全局搜索" })).toBeFocused();
  });
});

// ── #1541：移动端触控热区（≥44px）与响应式布局（375×812 / 390×844 / 320×720 / 200% zoom）──
// 断言口径：主交互控件命中盒 min(width, height) ≥ 44；弹窗内的原生复选框可见尺寸 ≥24
// （由整格/整行标签提供 ≥44 命中区）；页面无横向溢出；实体操作列在移动端固定右侧可达。
const RESPONSIVE_VIEWPORTS = [
  { name: "375×812", width: 375, height: 812 },
  { name: "390×844", width: 390, height: 844 },
  { name: "320×720", width: 320, height: 720 },
];

async function expectTouchTarget(locator: Locator, label: string, min = 44) {
  await expect(locator, `${label} visible`).toBeVisible();
  const box = await locator.boundingBox();
  expect(box, `${label} box`).not.toBeNull();
  expect(Math.min(box!.width, box!.height), `${label} touch target ${JSON.stringify(box)}`).toBeGreaterThanOrEqual(min);
}

async function expectNoPageOverflow(page: Page, label: string) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${label} horizontal overflow`).toBeLessThanOrEqual(1);
}

async function mockCampaignRows(page: Page) {
  await page.route(/\/api\/admin\/campaigns(\?|$)/, (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    const rows = Array.from({ length: 2 }, (_, index) => ({
      id: String(index + 1),
      name: index === 0 ? "landing-compat-prepare-df72f364b921e7526a9f-inactiveCampaign" : "Campaign 02",
      state: index % 2 === 0 ? "active" : "inactive",
      default_source_id: "7",
      group_name: index % 2 === 0 ? "Group A" : "Group B",
    }));
    return route.fulfill({ json: { ok: true, total: 30, rows } });
  });
}

async function mockClickRows(page: Page) {
  await mockEntityFallbackLists(page);
  await page.route("**/api/admin/clicks**", (route) => {
    const rows = Array.from({ length: 2 }, (_, index) => ({
      ts: "2026-11-03T10:00:00Z",
      clickId: `c${index + 1}`,
      campaignId: "1",
      offerId: "offer-a",
      flowId: null,
      landingId: null,
      sourceId: null,
      subId: `s${index + 1}`,
      country: "US",
      device: "mobile",
      os: "iOS",
      browser: "Safari",
      isBot: false,
      isUnique: true,
    }));
    return route.fulfill({
      json: { ok: true, rows, has_more: false, next_before: null, next_before_id: null },
    });
  });
  await page.route("**/api/runtime/currency", (route) => route.fulfill({ json: { currency: "USD" } }));
  await mockNotificationsApi(page);
}

async function mockExportRows(page: Page) {
  await page.route("**/api/admin/exports**", (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "GET" && url.pathname === "/api/admin/exports") {
      return route.fulfill({
        json: {
          ok: true,
          rows: [
            {
              id: "1",
              file_name: "report-001.csv",
              format: "csv",
              size_bytes: 120,
              created_at: "2026-11-10T12:00:00Z",
            },
            {
              id: "2",
              file_name: "report-002.csv",
              format: "csv",
              size_bytes: 120,
              created_at: "2026-11-10T12:00:00Z",
            },
          ],
          total: 2,
          has_more: false,
          snapshot_id: 2,
        },
      });
    }
    return route.fulfill({ json: { ok: true } });
  });
}

test.describe("#1541 mobile touch targets & reflow", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test.beforeEach(async ({ page }) => {
    await seedLocale(page, "en-US");
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await mockEntityApi(page);
  });

  for (const vp of RESPONSIVE_VIEWPORTS) {
    test(`${vp.name}: entity list controls ≥44px, actions pinned, long date truncated, no overflow`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await mockCampaignRows(page);
      await page.goto("/campaigns-mantine");
      await expect(page.getByTestId("campaigns-table").locator("tbody tr").first()).toBeVisible();

      const controls: Array<[string, Locator]> = [
        ["create", page.getByTestId("campaigns-create")],
        ["groups", page.getByTestId("campaigns-groups")],
        ["help", page.getByTestId("campaigns-help")],
        ["date", page.getByTestId("campaigns-date-range")],
        ["refresh", page.getByTestId("campaigns-refresh")],
        ["columns", page.getByTestId("campaigns-columns")],
        ["search", page.getByTestId("campaigns-search").locator("input")],
        ["filter-source", page.getByTestId("campaigns-filter-source").locator('input[role="combobox"]')],
        ["filter-group", page.getByTestId("campaigns-filter-group").locator('input[role="combobox"]')],
        ["filter-state", page.getByTestId("campaigns-filter-state").locator('input[role="combobox"]')],
        ["row-link", page.getByTestId("row-link-1")],
        ["row-report", page.getByTestId("row-report-1")],
        ["row-duplicate", page.getByTestId("row-duplicate-1")],
        ["row-export", page.getByTestId("row-export-1")],
        ["page-size", page.getByTestId("campaigns-page-size").locator('input[role="combobox"]')],
        ["page-jump", page.getByTestId("page-jump-input")],
        ["page-jump-go", page.getByTestId("page-jump-go")],
        ["export", page.getByTestId("campaigns-export")],
      ];
      for (const [label, locator] of controls) await expectTouchTarget(locator, label);

      // 行选择：整格可点（≥44），复选框可见尺寸 ≥24；批量栏按钮同样 44px。
      await expectTouchTarget(page.locator("td.mantine-datatable-row-selector-cell").first(), "row selection cell");
      await expectTouchTarget(page.locator("td.mantine-datatable-row-selector-cell input").first(), "row checkbox", 24);
      await page.locator("td.mantine-datatable-row-selector-cell").first().click();
      await expect(page.getByTestId("campaigns-bulk-bar")).toBeVisible();
      const bulkButtons = page.getByTestId("campaigns-bulk-bar").locator("button");
      const bulkCount = await bulkButtons.count();
      expect(bulkCount).toBeGreaterThan(0);
      for (let index = 0; index < bulkCount; index += 1) {
        await expectTouchTarget(bulkButtons.nth(index), `bulk button ${index}`);
      }
      await page.getByTestId("campaigns-bulk-clear").click();

      // 分页控件全部 ≥44。
      const paginationControls = page.getByTestId("campaigns-pagination").locator(".mantine-Pagination-control");
      const paginationCount = await paginationControls.count();
      expect(paginationCount).toBeGreaterThan(1);
      for (let index = 0; index < paginationCount; index += 1) {
        await expectTouchTarget(paginationControls.nth(index), `pagination control ${index}`);
      }

      // 操作列固定右侧：行导出在视口内可达，页面无横向溢出（表格在自身滚动容器内横滚）。
      const exportBox = await page.getByTestId("row-export-1").boundingBox();
      expect(exportBox).not.toBeNull();
      expect(exportBox!.x).toBeGreaterThanOrEqual(0);
      expect(exportBox!.x + exportBox!.width).toBeLessThanOrEqual(vp.width + 1);
      expect(await page.locator("[data-pinned=right]").count(), "pinned right action cells").toBeGreaterThan(0);
      await expectNoPageOverflow(page, `campaigns ${vp.name}`);

      // 长自定义日期范围：截断 + title 全文，按钮不撑出视口。
      await page.goto("/campaigns-mantine?since=2026-11-01&until=2026-11-30");
      await expect(page.getByTestId("campaigns-table").locator("tbody tr").first()).toBeVisible();
      const dateInfo = await page.evaluate(() => {
        const button = document.querySelector('[data-testid="campaigns-date-range"]') as HTMLElement;
        const label = button.querySelector(".tc-entity-date-label") as HTMLElement;
        const rect = button.getBoundingClientRect();
        return {
          title: button.getAttribute("title"),
          text: label.textContent,
          left: rect.left,
          right: rect.right,
          truncated: label.scrollWidth > label.clientWidth,
        };
      });
      expect(dateInfo.title).toBeTruthy();
      expect(dateInfo.title).toBe(dateInfo.text);
      expect(dateInfo.left).toBeGreaterThanOrEqual(0);
      expect(dateInfo.right).toBeLessThanOrEqual(vp.width + 1);
      expect(dateInfo.truncated).toBe(true);
      await expectNoPageOverflow(page, `long date ${vp.name}`);
    });

    test(`${vp.name}: logs & exports touch targets, picker reflow, no overflow`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await mockClickRows(page);
      await page.goto("/reports/clicks");
      await expect(page.getByTestId("click-table").locator("tbody tr").first()).toBeVisible();

      for (const [label, locator] of [
        ["filters", page.getByTestId("filters")],
        ["search", page.getByTestId("clicks-search")],
        ["date", page.getByTestId("log-quick-date")],
        ["refresh", page.getByRole("button", { name: "Refresh", exact: true })],
        ["column-picker", page.getByTestId("column-picker")],
        ["export", page.getByTestId("export")],
      ] as const) {
        await expectTouchTarget(locator, label);
      }
      // 快捷筛选在 <1024 折叠进 Filters，不挤出页头。
      await expect(page.getByTestId("quick-filter-campaign")).toBeHidden();
      await expectTouchTarget(page.getByTestId("pagination").locator('input[role="combobox"]'), "page-size");
      const pagerButtons = page.getByTestId("pagination").locator("button");
      for (let index = 0; index < (await pagerButtons.count()); index += 1) {
        await expectTouchTarget(pagerButtons.nth(index), `pager button ${index}`);
      }
      const logRow = await page.getByTestId("click-table").locator("tbody tr").first().boundingBox();
      expect(logRow!.height, "log row touch height").toBeGreaterThanOrEqual(44);
      await expectNoPageOverflow(page, `clicks ${vp.name}`);

      // 列选择器：面板在视口内、行 ≥44 且不挂 touch-action:none、复选框 ≥24、重排按钮 ≥44。
      await page.getByTestId("column-picker").click();
      const panel = page.getByTestId("column-picker-panel");
      await expect(panel).toBeVisible();
      const panelBox = await panel.boundingBox();
      expect(panelBox!.x).toBeGreaterThanOrEqual(0);
      expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(vp.width + 1);
      const pickerRow = panel.locator(".tc-column-picker-row").first();
      await expectTouchTarget(pickerRow, "picker row");
      expect(await pickerRow.evaluate((el) => getComputedStyle(el).touchAction)).not.toBe("none");
      await expectTouchTarget(panel.locator(".tc-check-hit").first(), "picker checkbox", 24);
      await expectTouchTarget(panel.locator(".tc-column-picker-move").first(), "picker move button");
      await page.keyboard.press("Escape");
      await expect(panel).toHaveCount(0);

      // 导出报表：搜索/提交/刷新/行内操作/分页均 ≥44。
      await mockExportRows(page);
      await page.goto("/reports/exported");
      await expect(page.getByTestId("exports-table")).toBeVisible();
      for (const [label, locator] of [
        ["export-search", page.getByTestId("exported-reports").locator('input[type="search"]')],
        ["export-submit", page.getByTestId("exported-reports").locator('button[type="submit"]')],
        ["export-refresh", page.getByRole("button", { name: "Refresh", exact: true })],
        ["export-download", page.getByTestId("exports-download-1")],
        ["export-delete", page.getByTestId("exports-delete-1")],
        ["export-page-size", page.getByTestId("exports-pagination").locator('input[role="combobox"]')],
      ] as const) {
        await expectTouchTarget(locator, label);
      }
      const exportPagerButtons = page.getByTestId("exports-pagination").locator("button");
      for (let index = 0; index < (await exportPagerButtons.count()); index += 1) {
        await expectTouchTarget(exportPagerButtons.nth(index), `export pager button ${index}`);
      }
      await expectNoPageOverflow(page, `exports ${vp.name}`);
    });

    test(`${vp.name}: dashboard KPIs wrap in viewport without forced inner scroll`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/");
      await expect(page.getByTestId("dashboard-kpis")).toBeVisible();
      const info = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('[data-testid="dashboard-kpis"] > article')].map((el) => {
          const rect = el.getBoundingClientRect();
          return { left: rect.left, right: rect.right, top: rect.top, height: rect.height };
        });
        const wrap = document.querySelector('[data-testid="dashboard-kpis-wrap"]') as HTMLElement;
        return {
          width: window.innerWidth,
          docWidth: document.documentElement.scrollWidth,
          cards,
          wrapScroll: wrap.scrollWidth,
          wrapClient: wrap.clientWidth,
          insideHorizontalScroller: Boolean(
            document.querySelector('[data-testid="dashboard-kpis"]')?.closest(".overflow-x-auto"),
          ),
        };
      });
      expect(info.docWidth).toBeLessThanOrEqual(info.width + 1);
      expect(info.cards).toHaveLength(7);
      for (const card of info.cards) {
        expect(card.left).toBeGreaterThanOrEqual(0);
        expect(card.right).toBeLessThanOrEqual(info.width + 1);
        expect(card.height).toBeGreaterThanOrEqual(56);
      }
      expect(info.insideHorizontalScroller).toBe(false);
      expect(info.wrapScroll).toBeLessThanOrEqual(info.wrapClient + 1);
      await expectNoPageOverflow(page, `dashboard ${vp.name}`);
    });
  }

  // 200% 缩放等效视口：1280×800 物理视口在 200% 下为 640×400 CSS px。
  test("200% zoom equivalent (640×400): core pages reflow without losing controls", async ({ page }) => {
    await page.setViewportSize({ width: 640, height: 400 });
    await mockCampaignRows(page);
    await mockClickRows(page);
    await mockExportRows(page);

    await page.goto("/");
    await expect(page.getByTestId("dashboard-kpis")).toBeVisible();
    const kpiInfo = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('[data-testid="dashboard-kpis"] > article')].map((el) => {
        const rect = el.getBoundingClientRect();
        return { left: rect.left, right: rect.right };
      });
      return { width: window.innerWidth, docWidth: document.documentElement.scrollWidth, cards };
    });
    expect(kpiInfo.docWidth).toBeLessThanOrEqual(kpiInfo.width + 1);
    expect(kpiInfo.cards).toHaveLength(7);
    for (const card of kpiInfo.cards) {
      expect(card.left).toBeGreaterThanOrEqual(0);
      expect(card.right).toBeLessThanOrEqual(kpiInfo.width + 1);
    }

    await page.goto("/campaigns-mantine?since=2026-11-01&until=2026-11-30");
    await expect(page.getByTestId("campaigns-table").locator("tbody tr").first()).toBeVisible();
    for (const testId of ["campaigns-date-range", "campaigns-refresh", "campaigns-columns", "campaigns-export"]) {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box, `${testId} visible at 200% zoom`).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(641);
    }
    await expectNoPageOverflow(page, "200% zoom campaigns");

    await page.goto("/reports/clicks");
    await expect(page.getByTestId("click-table").locator("tbody tr").first()).toBeVisible();
    for (const testId of ["filters", "log-quick-date", "column-picker"]) {
      const box = await page.getByTestId(testId).boundingBox();
      expect(box, `${testId} visible at 200% zoom`).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(641);
    }
    // 640 宽（200% 缩放）页头仍保持紧凑单行，次要快捷筛选折叠进 Filters。
    const headerHeight = await page
      .locator("section > header")
      .first()
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(headerHeight).toBeLessThanOrEqual(60);
    await expect(page.getByTestId("quick-filter-campaign")).toBeHidden();
    await expectNoPageOverflow(page, "200% zoom clicks");

    await page.goto("/reports/exported");
    await expect(page.getByTestId("exports-table")).toBeVisible();
    for (const locator of [
      page.getByTestId("exported-reports").locator('input[type="search"]'),
      page.getByTestId("exported-reports").locator('button[type="submit"]'),
      page.getByRole("button", { name: "Refresh", exact: true }),
    ]) {
      const box = await locator.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(641);
    }
    await expectNoPageOverflow(page, "200% zoom exports");
  });

  // 四个主题下触控尺寸与布局一致（浅色/柔和/深色/高对比深色）。
  for (const theme of ["light", "soft", "dark", "dark-hc"]) {
    test(`theme ${theme}: mobile entity toolbar keeps 44px targets and no overflow`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.addInitScript((value) => localStorage.setItem("tc-theme", value), theme);
      await mockCampaignRows(page);
      await page.goto("/campaigns-mantine");
      await expect(page.getByTestId("campaigns-table").locator("tbody tr").first()).toBeVisible();
      await expectTouchTarget(page.getByTestId("campaigns-refresh"), `${theme} refresh`);
      await expectTouchTarget(page.getByTestId("campaigns-date-range"), `${theme} date`);
      await expectTouchTarget(page.getByTestId("row-export-1"), `${theme} row export`);
      await expectNoPageOverflow(page, `theme ${theme} campaigns`);
    });
  }
});

// ── #1582：Archive tablist 移动端单行横滑（Mantine ScrollArea，替代 flex-wrap 多行）──
test.describe("#1582 Archive tablist mobile horizontal scroll", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test.beforeEach(async ({ page }) => {
    await seedLocale(page, "en-US");
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await mockEntityApi(page);
    await mockArchiveApi(page);
  });

  for (const vp of RESPONSIVE_VIEWPORTS.filter(({ width }) => width === 375 || width === 390)) {
    test(`${vp.name}: tablist stays a single scrollable row without page overflow`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/maintenance/archive?tab=offers");
      const tablist = page.getByRole("tablist", { name: "Archive object types" });
      await expect(tablist).toBeVisible();
      // ARIA tablist / tabpanel 契约不变。
      await expect(page.getByTestId("archive-tab-offers")).toHaveAttribute("aria-selected", "true");
      await expect(page.getByTestId("archive-tab-offers")).toHaveAttribute("aria-controls", "archive-panel");
      await expect(page.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "archive-tab-offers");
      await expectNoPageOverflow(page, `archive ${vp.name}`);

      // 9 个 tab 单行：顶边一致（不再换行成多行）。
      const tabs = tablist.getByRole("tab");
      await expect(tabs).toHaveCount(9);
      const tops = await tabs.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
      expect(new Set(tops).size, `archive tab rows ${JSON.stringify(tops)}`).toBe(1);

      // 横向滚动由 Mantine ScrollArea 的 viewport 承担：内容宽 > 视口宽，页面本身不溢出。
      const scroll = await page
        .getByTestId("archive-tabs-scroll")
        .locator("[data-scrollarea-viewport]")
        .evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth }));
      expect(scroll.scrollWidth, "archive tablist overflows inside ScrollArea viewport").toBeGreaterThan(
        scroll.clientWidth,
      );
      await expectNoPageOverflow(page, `archive scroll ${vp.name}`);

      // 键盘可达：ArrowRight 切到下一个 tab（TABS 顺序：offers 之后是 landings）并保持焦点，URL 同步。
      await page.getByTestId("archive-tab-offers").focus();
      await page.keyboard.press("ArrowRight");
      await expect(page.getByTestId("archive-tab-landings")).toHaveAttribute("aria-selected", "true");
      await expect(page.getByTestId("archive-tab-landings")).toBeFocused();
      await expect(page).toHaveURL(/[?&]tab=landings/);

      // End 跳到最右侧 tab（初始在视口外）：自动滚入可视区，tabpanel 标签同步。
      await page.keyboard.press("End");
      const users = page.getByTestId("archive-tab-users");
      await expect(users).toHaveAttribute("aria-selected", "true");
      await expect(users).toBeFocused();
      await expect(users).toBeInViewport();
      await expect(page).toHaveURL(/[?&]tab=users/);
      await expect(page.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "archive-tab-users");
      await expectNoPageOverflow(page, `archive users ${vp.name}`);
    });
  }
});

test.describe("#1541 coarse pointer degrades drag reorder to 44px buttons", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("touch: header drag does not steal scroll; column panel buttons reorder at 44px", async ({ page }) => {
    await seedLocale(page, "en-US");
    await mockDashboardApi(page);
    await mockSettingsApi(page);
    await mockBrandingApi(page);
    await mockEntityApi(page);
    await mockCampaignRows(page);
    await mockClickRows(page);

    await page.goto("/campaigns-mantine");
    await expect(page.getByTestId("campaigns-table").locator("tbody tr").first()).toBeVisible();
    expect(await page.evaluate(() => window.matchMedia("(pointer: coarse)").matches)).toBe(true);

    const order = () =>
      page
        .getByTestId("campaigns-table")
        .locator("thead th [data-col-key]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-col-key")));
    const before = await order();
    // 触摸端表头不再挂拖拽握柄/列宽握柄，也不对整行设置 touch-action:none。
    await expect(page.getByTestId("campaigns-col-grip-name")).toBeHidden();
    await expect(page.getByTestId("campaigns-col-resize-name")).toBeHidden();
    expect(
      await page.getByTestId("campaigns-col-header-name").evaluate((el) => getComputedStyle(el).touchAction),
    ).not.toBe("none");
    // 在表头标题上拖动不会改列序（滚动优先）。
    const title = page.getByTestId("campaigns-col-header-name");
    const tbox = (await title.boundingBox())!;
    await page.mouse.move(tbox.x + 12, tbox.y + tbox.height / 2);
    await page.mouse.down();
    await page.mouse.move(tbox.x + 160, tbox.y + tbox.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    expect(await order()).toEqual(before);

    // 列选择面板：左右移按钮 44px，一键完成重排。
    await page.getByTestId("campaigns-columns").click();
    const panel = page.getByTestId("campaigns-columns-panel");
    await expect(panel).toBeVisible();
    await expectTouchTarget(page.getByTestId("campaigns-column-left-id"), "entity move button");
    await page.getByTestId("campaigns-column-left-id").click();
    await expect.poll(order).toEqual(["id", "name", ...before.slice(2)]);
    await page.keyboard.press("Escape");

    // 日志列选择器：面板行可滚动（无 touch-action:none），拖拽握柄隐藏，移动按钮 44px 且可重排。
    await page.goto("/reports/clicks");
    await expect(page.getByTestId("click-table").locator("tbody tr").first()).toBeVisible();
    const logOrder = () =>
      page
        .getByTestId("click-table")
        .locator("thead [data-col-key]")
        .evaluateAll((els) => els.map((el) => el.getAttribute("data-col-key")));
    const logBefore = await logOrder();
    await page.getByTestId("column-picker").click();
    const picker = page.getByTestId("column-picker-panel");
    await expect(picker).toBeVisible();
    const row = picker.locator(".tc-column-picker-row").first();
    await expectTouchTarget(row, "picker row");
    expect(await row.evaluate((el) => getComputedStyle(el).touchAction)).not.toBe("none");
    await expect(row.locator(".tc-drag-handle")).toBeHidden();
    await expectTouchTarget(page.getByTestId("col-move-left-ts"), "log move button");
    await page.getByTestId("col-move-left-ts").click();
    await expect.poll(logOrder).toEqual(["ts", "clickId", ...logBefore.slice(2)]);
  });
});
