// system-settings-archive-disclosure.spec.ts —— #499 D08 归档保留策略披露。
// 仅断言 System 页「保存前」可见的 Archive 保留事实（天数、触发时机、永久清理、0 保留全部），
// 并计数 `/api/admin/archive` 请求恒为 0：不打开 Archive、不发真实远端流量、不保存。
// 沿用 settings.spec.ts 的 auth stub 与 mockSettingsApi（default system.archiveRetentionDays=60）。
import { expect, test, type Page } from "@playwright/test";

import { mockSettingsApi, seedLocale } from "./helpers";

async function openSystemWithEffective(
  page: Page,
  effective: number | null,
): Promise<{ archiveRequests: () => number }> {
  let archiveCount = 0;
  await page.route("**/api/admin/archive**", (route) => {
    archiveCount += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, entity: "offers", retentionDays: 60, purged: 0, counts: {}, rows: [] }),
    });
  });
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  const state = await mockSettingsApi(page);
  // 注入只读 effective 元数据：表单默认 60 / 运行时实际 1（或 null=禁用）。
  state.data.settingsEffective = { system: { archiveRetentionDays: effective } };
  await seedLocale(page);
  await page.goto("/settings/system");
  return { archiveRequests: () => archiveCount };
}

test("#499 D08：effective 元数据披露实际生效值（表单 60 / 实际 1）", async ({ page }) => {
  const { archiveRequests } = await openSystemWithEffective(page, 1);
  // 表单默认值仍为 60（merge 回落），但服务端 effective 披露运行时实际 1 天。
  await expect(page.getByLabel("Archive retention")).toHaveValue("60");
  await expect(page.getByTestId("archive-effective")).toContainText("Effective archive retention: 1 day(s)");
  expect(archiveRequests()).toBe(0);
});

test("#499 D08：effective 为 null（非法存量值）时如实披露自动清理不可用", async ({ page }) => {
  const { archiveRequests } = await openSystemWithEffective(page, null);
  await expect(page.getByTestId("archive-effective")).toContainText("automatic cleanup is unavailable");
  expect(archiveRequests()).toBe(0);
});

async function openSystem(page: Page): Promise<{ archiveRequests: () => number }> {
  let archiveCount = 0;
  // 进入 /settings/system 之前先注册阻断 + 计数：任何 Archive API 请求都不放行。
  await page.route("**/api/admin/archive**", (route) => {
    archiveCount += 1;
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, entity: "offers", retentionDays: 60, purged: 0, counts: {}, rows: [] }),
    });
  });
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockSettingsApi(page);
  await seedLocale(page);
  await page.goto("/settings/system");
  return { archiveRequests: () => archiveCount };
}

test("#499 D08：保存前可见保留天数、触发时机、永久清理与 0 保留全部", async ({ page }) => {
  const { archiveRequests } = await openSystem(page);

  // 保留天数（单位 days 由 UnitInput 的 unit 呈现）在保存前可见。
  await expect(page.getByLabel("Archive retention")).toHaveValue("60");

  // 触发时机：字段 hint 与底部说明各出现一次“打开 Archive 时执行”。
  await expect(page.getByText(/^Applied when the Archive page is opened:/)).toBeVisible();
  await expect(page.getByText(/Archive retention is applied when the Archive page is opened:/)).toBeVisible();

  // 永久清理 / 不可恢复：hint 与底部说明同时声明，共 2 处。
  await expect(page.getByText(/permanently deleted and cannot be restored/)).toHaveCount(2);
  // 0 保留全部：hint 与底部说明同时声明，共 2 处。
  await expect(page.getByText(/0 keeps all/)).toHaveCount(2);

  // 审计保留描述跟随“审计记录写入”触发（非点保存按钮本身）。
  await expect(
    page.getByText("Audit log retention is applied when a settings change is recorded", { exact: false }),
  ).toBeVisible();
  // 仍未应用的项如实标注。
  await expect(page.getByText(/saved but are not applied yet/)).toBeVisible();

  // 改为 0 后“0 保留全部”仍在保存前可见。
  await page.getByLabel("Archive retention").fill("0");
  await expect(page.getByText(/0 keeps all/)).toHaveCount(2);
  await expect(page.getByText(/^Applied when the Archive page is opened:/)).toBeVisible();

  expect(archiveRequests()).toBe(0);
});

test("#499 D08：System 会话不发出任何 Archive API 请求", async ({ page }) => {
  const { archiveRequests } = await openSystem(page);
  await expect(page.getByLabel("Archive retention")).toHaveValue("60");

  // 等待设置读取与页面渲染稳定后再计数：System 页自身不应触发 Archive 请求。
  await expect(page.getByText("Archive retention is applied", { exact: false })).toBeVisible();
  await expect(page.getByText(/cannot be restored/)).toHaveCount(2);

  expect(archiveRequests()).toBe(0);
});
