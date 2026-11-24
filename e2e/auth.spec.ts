import { test, expect } from "@playwright/test";

import { mockEntityApi } from "./helpers";

// FE4 鉴权：未登录守卫、登录成功换取 token、失败提示、退出清 token。
// 本文件显式清空全局注入的 storageState，从「无会话」开始。
test.use({ storageState: { cookies: [], origins: [] } });

function mockStats(page: import("@playwright/test").Page) {
  return page.route("**/api/stats/summary**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        clicks: 0,
        uniques: 0,
        conversions: 0,
        rejected: 0,
        cost: 0,
        revenue: 0,
        payout: 0,
        profit: 0,
        roi: 0,
        conversionRate: 0,
      }),
    }),
  );
}

test("未登录访问管理路由 → /login?next=…", async ({ page }) => {
  await page.goto("/offers?x=1");
  await expect(page).toHaveURL(/\/login\?next=%2Foffers%3Fx%3D1/);
  await expect(page.getByRole("heading", { name: "管理员登录", exact: true })).toBeVisible();
  await expect(page.getByLabel("用户名")).toBeVisible();
});

test("登录成功 → 写入 token 并回到 next 页", async ({ page }) => {
  await mockStats(page);
  await mockEntityApi(page);
  await page.route("**/api/report/over**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [] }),
    }),
  );
  await page.route("**/api/admin/auth/login", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, token: "e2e-jwt", token_type: "Bearer", expires_in: 43200 }),
    }),
  );

  await page.goto("/login?next=%2Foffers");
  await page.getByLabel("用户名").fill("admin");
  await page.getByLabel("密码").fill("e2e-mock-password");
  await page.getByRole("button", { name: "登录" }).click();

  await expect(page).toHaveURL(/\/offers$/);
  // #44：对象列表页无 h1（参考实现对齐），页面标识由 entity-table + help 链接承载。
  await expect(page.getByTestId("entity-table")).toBeVisible();
  // 帮助链接文案随语言切换（zh-CN 默认），断言走稳定 testid 而不是可见文案。
  await expect(page.getByTestId("entity-help")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBe("e2e-jwt");
});

test("登录失败 → 本地化通用凭据提示，切换语言后仍停留登录页", async ({ page }) => {
  await page.route("**/api/admin/auth/login", (r) =>
    r.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, status: 401, error: "invalid credentials" }),
    }),
  );

  await page.goto("/login");
  await page.getByLabel("用户名").fill("admin");
  await page.getByLabel("密码").fill("wrong");
  await page.getByRole("button", { name: "登录" }).click();

  await expect(page.getByRole("alert")).toHaveText("用户名或密码不正确。");
  await page.getByRole("button", { name: "Switch to English", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Incorrect username or password.");
  await expect(page).toHaveURL(/\/login$/);
});

test("退出登录 → 清 token 并回 /login", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("admin.token", "e2e-token"));
  await page.route("**/api/report/over**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) }),
  );
  // Dashboard 首屏还会拉 campaigns 与 recent clicks；不桩掉会 401 清 token 并跳登录，
  // 与“点击账户菜单”竞争导航，导致点击超时。
  await page.route("**/api/admin/clicks**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, since: "", limit: 10, rows: [], next_before: null }),
    }),
  );
  await mockEntityApi(page);
  await mockStats(page);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Dashboard", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "账户", exact: true }).click();
  await page.getByRole("menuitem", { name: "退出登录", exact: true }).click();

  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBeNull();
});

test("token 过期访问 /users → 清 token 并跳 /login?next=%2Fusers", async ({ page }) => {
  // addInitScript 每次导航都会执行；用 sessionStorage 标记只注入一次，否则清 token 后又被写回。
  await page.addInitScript(() => {
    if (!sessionStorage.getItem("e2e-token-seeded")) {
      localStorage.setItem("admin.token", "expired-token");
      sessionStorage.setItem("e2e-token-seeded", "1");
    }
  });
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, status: 401, error: "unauthorized" }),
    }),
  );

  await page.goto("/users");
  await expect(page).toHaveURL(/\/login\?next=%2Fusers/);
  expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBeNull();
});
