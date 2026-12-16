// #1549 双语核心路径：日志（列/筛选/日期弹层/详情/列选择器）、导出时间口径、设置/维护页
// 在 zh-CN 与 en-US 下保持单语，并验证同一时间在语言切换后仍按 reportTimezone 一致显示。
import { expect, test, type Page } from "@playwright/test";

import {
  mockBrandingApi,
  mockDashboardApi,
  mockEntityFallbackLists,
  mockSettingsApi,
  pinReportTimezone,
  seedLocale,
} from "./helpers";

type Lang = "zh-CN" | "en-US";

const CLICK_ROW = {
  ts: "2026-11-03T10:00:00Z",
  clickId: "c1",
  campaignId: "camp-1",
  offerId: "offer-a",
  flowId: null,
  landingId: null,
  sourceId: null,
  subId: "s1",
  country: "US",
  device: "mobile",
  os: "iOS",
  browser: "Safari",
  isBot: false,
  isUnique: true,
};

async function mockClickLog(page: Page) {
  await mockDashboardApi(page);
  await mockBrandingApi(page);
  await mockEntityFallbackLists(page);
  await page.route("**/api/runtime/currency", (route) =>
    route.fulfill({ json: { ok: true, currency: "USD", timezone: "UTC" } }),
  );
  await page.route("**/api/admin/clicks**", (route) =>
    route.fulfill({
      json: { ok: true, rows: [CLICK_ROW], has_more: false, next_before: null, next_before_id: null },
    }),
  );
}

const LOG_COPY: Record<
  Lang,
  {
    heading: string;
    filters: string;
    searchAria: string;
    clickUuid: string;
    dateTime: string;
    columnSettings: string;
    columnPickerTitle: string;
    columnSearch: string;
    selectAll: string;
    reset: string;
    dialogTitle: string;
    addFilter: string;
    filterField: string;
    dateRange: string;
    today: string;
    customStart: string;
    applyCustom: string;
    cancel: string;
    viewDetails: string;
    detailsTitle: string;
    close: string;
    ids: string;
    missingFields: RegExp;
  }
> = {
  "en-US": {
    heading: "Clicks log",
    filters: "Filters",
    searchAria: "Search clicks by ID",
    clickUuid: "Click UUID",
    dateTime: "Date and time",
    columnSettings: "Column settings",
    columnPickerTitle: "Columns selector",
    columnSearch: "Search columns",
    selectAll: "Select All",
    reset: "Reset",
    dialogTitle: "Filters",
    addFilter: "Add filter",
    filterField: "Filter field 1",
    dateRange: "Date range",
    today: "Today",
    customStart: "Custom start time",
    applyCustom: "Apply custom range",
    cancel: "Cancel",
    viewDetails: "View click details c1",
    detailsTitle: "Click details",
    close: "Close",
    ids: "IDs",
    missingFields: /^Missing fields \(\d+\)$/,
  },
  "zh-CN": {
    heading: "点击日志",
    filters: "筛选",
    searchAria: "按 ID 搜索点击",
    clickUuid: "点击 UUID",
    dateTime: "日期与时间",
    columnSettings: "列设置",
    columnPickerTitle: "列选择器",
    columnSearch: "搜索列",
    selectAll: "全选",
    reset: "重置",
    dialogTitle: "筛选",
    addFilter: "添加筛选",
    filterField: "筛选字段 1",
    dateRange: "日期范围",
    today: "今天",
    customStart: "自定义开始时间",
    applyCustom: "应用自定义范围",
    cancel: "取消",
    viewDetails: "查看点击详情 c1",
    detailsTitle: "点击详情",
    close: "关闭",
    ids: "标识",
    missingFields: /^缺失字段（\d+）$/,
  },
};

for (const lang of ["en-US", "zh-CN"] as const) {
  const c = LOG_COPY[lang];

  test(`${lang}: click log chrome, column picker, filters, date range and details stay single-language`, async ({
    page,
  }) => {
    await mockClickLog(page);
    await seedLocale(page, lang);
    await page.goto("/reports/clicks");

    await expect(page.getByRole("heading", { name: c.heading, exact: true })).toBeVisible();
    await expect(page.getByTestId("filters")).toHaveText(c.filters);
    await expect(page.getByTestId("clicks-search")).toHaveAttribute("aria-label", c.searchAria);
    const table = page.getByTestId("click-table");
    await expect(table.locator('[data-col-key="clickId"]')).toContainText(c.clickUuid);
    await expect(table.locator('[data-col-key="ts"]')).toContainText(c.dateTime);

    // ColumnPicker: localized title, search aria, Select All, Reset (no reverse-language pollution).
    await expect(page.getByTestId("column-picker")).toHaveAttribute("aria-label", c.columnSettings);
    await page.getByTestId("column-picker").click();
    const panel = page.getByTestId("column-picker-panel");
    await expect(panel).toContainText(c.columnPickerTitle);
    await expect(page.getByTestId("column-search")).toHaveAttribute("aria-label", c.columnSearch);
    await expect(panel.getByRole("checkbox", { name: c.selectAll, exact: true })).toBeVisible();
    await expect(panel.getByRole("button", { name: c.reset, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    // Filters dialog + nested DateRange use localized aria and buttons; Cancel is not Close.
    await page.getByTestId("filters").click();
    const filters = page.getByRole("dialog", { name: c.dialogTitle, exact: true });
    await expect(filters).toBeVisible();
    await filters.getByRole("button", { name: c.addFilter, exact: true }).click();
    await expect(filters.getByLabel(c.filterField, { exact: true })).toBeVisible();
    const dateTrigger = filters.getByRole("button", { name: c.dateRange, exact: true });
    await dateTrigger.click();
    const dates = page.getByRole("dialog", { name: c.dateRange, exact: true });
    await expect(dates.getByRole("button", { name: c.today, exact: true })).toBeVisible();
    await expect(dates.getByLabel(c.customStart)).toBeVisible();
    await expect(dates.getByRole("button", { name: c.applyCustom, exact: true })).toBeVisible();
    await expect(dates.getByRole("button", { name: c.cancel, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dates).toHaveCount(0);
    await expect(filters).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(filters).toHaveCount(0);

    // Record details: localized title/close/groups/missing fields; values remain readable.
    await table.getByRole("button", { name: c.viewDetails, exact: true }).click();
    const details = page.getByRole("dialog", { name: c.detailsTitle, exact: true });
    await expect(details).toBeVisible();
    await expect(details.getByRole("button", { name: c.close, exact: true })).toBeVisible();
    await expect(details.locator("h3").first()).toHaveText(c.ids);
    await expect(details.locator("summary")).toHaveText(c.missingFields);
    await expect(details.getByTestId("detail-clickId").locator("dd")).toHaveText("c1");
    await page.keyboard.press("Escape");
    await expect(details).toHaveCount(0);
  });
}

test("zh-CN → en-US switches log chrome without leaving mixed language", async ({ page }) => {
  await mockClickLog(page);
  await seedLocale(page, "zh-CN");
  await page.goto("/reports/clicks");
  await expect(page.getByRole("heading", { name: "点击日志", exact: true })).toBeVisible();
  await page.getByTestId("language-switcher").click();
  await expect(page.getByRole("heading", { name: "Clicks log", exact: true })).toBeVisible();
  await expect(page.getByTestId("filters")).toHaveText("Filters");
  await expect(page.getByTestId("clicks-search")).toHaveAttribute("aria-label", "Search clicks by ID");
  await expect(page.getByTestId("click-table").locator('[data-col-key="clickId"]')).toContainText("Click UUID");
  await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
});

for (const lang of ["zh-CN", "en-US"] as const) {
  test(`${lang}: exported-report timestamps render in the Settings → Main timezone and format consistently`, async ({
    page,
  }) => {
    await mockDashboardApi(page);
    await mockBrandingApi(page);
    await pinReportTimezone(page, "Asia/Shanghai");
    await page.route("**/api/admin/exports?**", (route) =>
      route.fulfill({
        json: {
          ok: true,
          limit: 25,
          offset: 0,
          total: 1,
          has_more: false,
          snapshot_id: 1,
          rows: [
            {
              id: "1",
              file_name: "clicks-log-24h.csv",
              format: "csv",
              size_bytes: 120,
              created_at: "2026-11-01T00:00:00.000Z",
            },
          ],
        },
      }),
    );
    await seedLocale(page, lang);
    await page.goto("/reports/exported");
    await expect(
      page.getByRole("heading", { name: lang === "zh-CN" ? "导出的报表" : "Exported reports" }),
    ).toBeVisible();
    const time = page.getByTestId("exports-row-1").locator("time");
    // 2026-11-01T00:00:00Z == 2026-11-01 08:00:00 in Asia/Shanghai; fixed sortable format, not host locale.
    await expect(time).toHaveText("2026-11-01 08:00:00");
    await expect(time).toHaveAttribute("title", "2026-11-01T00:00:00.000Z");
    await expect(page.getByTestId("exports-timezone-note")).toContainText(
      lang === "zh-CN" ? "时间按 UTC+8 显示。" : "Times are shown in UTC+8.",
    );
  });
}

test("zh-CN settings/maintenance keep their own language (Main, System, Audit, Archive)", async ({ page }) => {
  await mockDashboardApi(page);
  await mockBrandingApi(page);
  await mockSettingsApi(page);
  await page.route("**/api/admin/settings/audit**", (route) =>
    route.fulfill({ json: { ok: true, projection: "view", limit: 25, rows: [] } }),
  );
  await page.route("**/api/admin/archive**", (route) =>
    route.fulfill({ json: { ok: true, entity: "campaigns", retentionDays: 60, purged: 0, counts: {}, rows: [] } }),
  );
  await seedLocale(page, "zh-CN");

  await page.goto("/settings/main");
  await expect(page.getByRole("heading", { name: "常规设置", exact: true })).toBeVisible();
  await expect(page.getByLabel("落地页 URL 路径")).toBeVisible();
  await expect(page.locator("#settings-report-timezone")).toHaveAccessibleName("报表时区");
  await expect(page.getByText("自定义时间区间", { exact: false })).toBeVisible();

  await page.goto("/settings/audit");
  await expect(page.getByRole("heading", { name: "设置审计", exact: true })).toBeVisible();
  await expect(page.getByTestId("settings-audit-empty")).toHaveText("尚未记录设置变更。");

  await page.goto("/maintenance/archive");
  await expect(page.getByRole("heading", { name: "归档", exact: true })).toBeVisible();
  await expect(page.getByRole("tablist", { name: "归档对象类型" })).toBeVisible();
  await expect(page.getByTestId("archive-delete-all")).toHaveText("删除全部归档");

  // Switching to English translates settings/main and archive chrome in place.
  await page.getByTestId("language-switcher").click();
  await expect(page.getByRole("heading", { name: "Archive", exact: true })).toBeVisible();
  await expect(page.getByRole("tablist", { name: "Archive object types" })).toBeVisible();
  // seedLocale 是每次文档加载都会写入 zh-CN 的 initScript；整页 goto 会把语言重置回中文。
  // 因此先进入 settings/main（仍为 zh-CN），再点语言切换器验证“原地翻译”。
  await page.goto("/settings/main");
  await expect(page.getByRole("heading", { name: "常规设置", exact: true })).toBeVisible();
  await page.getByTestId("language-switcher").click();
  await expect(page.getByRole("heading", { name: "Main settings", exact: true })).toBeVisible();
  await expect(page.locator("#settings-report-timezone")).toHaveAccessibleName("Report timezone");
});

// #1549 follow-up：第二批 Settings / Maintenance / Users 页面双语化后的单语断言。
for (const lang of ["zh-CN", "en-US"] as const) {
  const copy =
    lang === "zh-CN"
      ? {
          customMetricsTitle: "自定义指标",
          addNew: "新增",
          customMetricDialog: "自定义指标",
          name: "名称",
          formula: "公式",
          cancel: "取消",
          geoDbsTitle: "地理与 IP 数据库",
          geoDbsViews: "地理数据库视图",
          databases: "数据库",
          geoProfilesTitle: "地理配置",
          geoProfileDialog: "地理配置",
          countries: "国家/地区",
          logsTitle: "日志",
          logTypes: "日志类型",
          logSearch: "日志搜索",
          cleanLog: "清理日志",
          usersTitle: "用户",
          create: "新建",
        }
      : {
          customMetricsTitle: "Custom metrics",
          addNew: "Add new",
          customMetricDialog: "Custom metric",
          name: "Name",
          formula: "Formula",
          cancel: "Cancel",
          geoDbsTitle: "Geo & IP DBs",
          geoDbsViews: "Geo DB views",
          databases: "Databases",
          geoProfilesTitle: "Geo profiles",
          geoProfileDialog: "Geo profile",
          countries: "Countries",
          logsTitle: "Logs",
          logTypes: "Log types",
          logSearch: "Log search",
          cleanLog: "Clean log",
          usersTitle: "Users",
          create: "Create",
        };

  test(`${lang}: follow-up settings, maintenance and users pages stay single-language`, async ({ page }) => {
    await mockDashboardApi(page);
    await mockBrandingApi(page);
    await mockSettingsApi(page);
    await page.route("**/api/admin/users", (route) =>
      route.fulfill({
        json: {
          ok: true,
          users: [],
          environmentAdmin: { username: "admin", role: "administrator" },
        },
      }),
    );
    await seedLocale(page, lang);

    await page.goto("/settings/custom-metrics");
    await expect(page.getByRole("heading", { name: copy.customMetricsTitle, exact: true })).toBeVisible();
    await expect(page.getByTestId("custom-metric-add")).toHaveText(copy.addNew);
    await page.getByTestId("custom-metric-add").click();
    const metricDialog = page.getByRole("dialog", { name: copy.customMetricDialog, exact: true });
    await expect(metricDialog.getByLabel(copy.name, { exact: true })).toBeVisible();
    await expect(metricDialog.getByLabel(copy.formula, { exact: true })).toBeVisible();
    await expect(metricDialog.getByRole("button", { name: copy.cancel, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.goto("/settings/geo-dbs");
    await expect(page.getByRole("heading", { name: copy.geoDbsTitle, exact: true })).toBeVisible();
    await expect(page.getByRole("tablist", { name: copy.geoDbsViews, exact: true })).toBeVisible();
    await expect(page.getByRole("tab", { name: copy.databases, exact: true })).toBeVisible();

    await page.goto("/maintenance/geo-profiles");
    await expect(page.getByRole("heading", { name: copy.geoProfilesTitle, exact: true })).toBeVisible();
    await page.getByTestId("geo-profile-create").click();
    const geoDialog = page.getByRole("dialog", { name: copy.geoProfileDialog, exact: true });
    await expect(geoDialog.getByLabel(copy.name, { exact: true })).toBeVisible();
    await expect(geoDialog.getByLabel(copy.countries, { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.goto("/maintenance/logs");
    await expect(page.getByRole("heading", { name: copy.logsTitle, exact: true })).toBeVisible();
    await expect(page.getByRole("tablist", { name: copy.logTypes, exact: true })).toBeVisible();
    await expect(page.getByLabel(copy.logSearch, { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: copy.cleanLog, exact: true })).toBeVisible();

    await page.goto("/users");
    await expect(page.getByRole("heading", { name: copy.usersTitle, exact: true })).toBeVisible();
    await expect(page.getByTestId("user-create")).toHaveText(copy.create);
  });
}
