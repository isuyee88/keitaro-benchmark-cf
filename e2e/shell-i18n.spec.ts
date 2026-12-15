import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

// #474 壳层 i18n 收口：AppShell 侧栏/动作弹层、GlobalSearch、HelpPanel（菜单与标题）、
// Integrations 页面 chrome 在 zh-CN / en-US 下各自单语，不残留另一语言。
// 正文段落（lib/help.ts）与列表/实体标签属其它模块，不在本包断言范围。

type Lang = "zh-CN" | "en-US";

const CASES = {
  "zh-CN": {
    searchOpen: "打开搜索",
    searchLabel: "全局搜索",
    searchPlaceholder: "搜索",
    searchEmpty: "无匹配项",
    helpTrigger: "帮助",
    helpFirstItem: "广告活动",
    helpDialog: "帮助 · 广告活动",
    integrationsHref: "/integrations",
    integrationsH1: "集成",
    suggest: "建议新增集成",
    tiktokDescription: "接收广告花费并向 TikTok 回传转化",
    note: "卡片对齐参考站的集成目录",
    deleteLabel: "删除统计数据",
    deleteDescription: "删除统计数据已有意禁用：未开放数据删除端点，因此管理界面无法抹除已记录的流量。",
  },
  "en-US": {
    searchOpen: "Open search",
    searchLabel: "Global search",
    searchPlaceholder: "Search",
    searchEmpty: "No matches",
    helpTrigger: "Help",
    helpFirstItem: "Campaigns",
    helpDialog: "Help · Campaigns",
    integrationsHref: "/integrations",
    integrationsH1: "Integrations",
    suggest: "Suggest integration",
    tiktokDescription: "Receiving costs and sending conversions to TikTok",
    note: "Cards mirror the reference integration catalog",
    deleteLabel: "Delete statistics",
    deleteDescription:
      "Deleting statistics is intentionally disabled: no data-deletion endpoint is exposed, so recorded traffic cannot be erased from the admin UI.",
  },
} as const;

async function openShell(page: Page, lang: Lang): Promise<void> {
  await mockDashboardApi(page);
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockEntityApi(page);
  await page.addInitScript((lng) => localStorage.setItem("i18nextLng", lng), lang);
  await page.goto("/");
  // 页面正文标题不属壳层范围（可能仍为源码英文），以壳层元素证明应用已渲染；
  // 语言生效由后续语言敏感标签断言证明（不依赖 html lang 的事件时序）。
  await expect(page.getByTestId("app-sidebar")).toBeVisible();
}

for (const lang of ["zh-CN", "en-US"] as const) {
  const c = CASES[lang];

  test(`${lang}: 侧栏与全局搜索跟随语言`, async ({ page }) => {
    await openShell(page, lang);
    const sidebar = page.getByTestId("app-sidebar");
    await expect(
      sidebar.getByRole("link", { name: lang === "zh-CN" ? "仪表盘" : "Dashboard", exact: true }),
    ).toBeVisible();
    await expect(sidebar.getByRole("link", { name: c.integrationsH1, exact: true })).toBeVisible();
    // 另一语言的同标签不出现（单语而非混排）。
    await expect(page.getByRole("link", { name: lang === "zh-CN" ? "Integrations" : "集成", exact: true })).toHaveCount(
      0,
    );

    await page.getByRole("button", { name: c.searchOpen, exact: true }).click();
    const search = page.getByRole("textbox", { name: c.searchLabel });
    await expect(search).toHaveAttribute("placeholder", c.searchPlaceholder);
    await search.fill("zzz-no-hit");
    await expect(page.getByRole("dialog", { name: c.searchLabel })).toContainText(c.searchEmpty);
    await page.keyboard.press("Escape");
  });

  test(`${lang}: 帮助菜单与弹层标题跟随语言`, async ({ page }) => {
    await openShell(page, lang);
    const trigger = page.getByRole("button", { name: c.helpTrigger, exact: true });
    await trigger.click();
    const first = page.getByRole("menuitem").first();
    await expect(first).toHaveText(c.helpFirstItem);
    // 另一语言的主题名不出现。
    await expect(first).not.toHaveText(lang === "zh-CN" ? "Campaigns" : "广告活动");
    await first.press("Enter");
    const dialog = page.getByRole("dialog", { name: c.helpDialog });
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test(`${lang}: Integrations 页面 chrome 跟随语言`, async ({ page }) => {
    await openShell(page, lang);
    await page.goto(c.integrationsHref);
    await expect(page.getByRole("heading", { name: c.integrationsH1, exact: true })).toBeVisible();
    const pageSection = page.getByTestId("integrations-page");
    await expect(pageSection.getByRole("link", { name: c.suggest, exact: true })).toBeVisible();
    const tiktok = page.getByTestId("integration-tiktok");
    await expect(tiktok).toContainText(c.tiktokDescription);
    await expect(pageSection).toContainText(c.note);
  });

  test(`${lang}: 删除统计为禁用入口并说明原因（无死胡同弹层）`, async ({ page }) => {
    await openShell(page, lang);
    await page.getByTestId("app-nav-maintenance").click();
    const item = page.getByTestId("app-nav-item-delete-statistics");
    await expect(item).toBeVisible();
    await expect(item).toHaveAttribute("aria-disabled", "true");
    await expect(item).toContainText(c.deleteLabel);
    await expect(item).toHaveAttribute("aria-describedby", "app-nav-disabled-delete-statistics");
    await expect(page.locator("#app-nav-disabled-delete-statistics")).toHaveText(c.deleteDescription);
    await item.click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
}
