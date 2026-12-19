import { test, expect } from "@playwright/test";

import { mockDashboardApi, mockEntityApi } from "./helpers";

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
  await page.getByLabel("密码", { exact: true }).fill("e2e-mock-password");
  await page.getByRole("button", { name: "登录" }).click();

  await expect(page).toHaveURL(/\/offers$/);
  await expect(page.getByTestId("object-list-offers")).toBeVisible();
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
  await page.getByLabel("密码", { exact: true }).fill("wrong");
  await page.getByRole("button", { name: "登录" }).click();

  await expect(page.getByRole("alert")).toHaveText("用户名或密码不正确。");
  // 错误以 role=alert 暴露，并通过 aria-describedby 与凭据字段关联。
  await expect(page.getByLabel("密码", { exact: true })).toHaveAttribute("aria-describedby", "login-error");
  await expect(page.getByLabel("密码", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await page.getByRole("button", { name: "Switch to English", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Incorrect username or password.");
  await expect(page).toHaveURL(/\/login$/);
});

test("未登录不显示返回仪表盘死链；已有会话时才展示返回入口", async ({ page }) => {
  await page.goto("/login");
  await expect(page.getByRole("link", { name: "返回仪表盘", exact: true })).toHaveCount(0);

  await page.addInitScript(() => localStorage.setItem("admin.token", "e2e-token"));
  await page.goto("/login");
  await expect(page.getByRole("link", { name: "返回仪表盘", exact: true })).toHaveCount(1);
});

test("密码可见性切换：aria-label 与 aria-pressed 同步", async ({ page }) => {
  await page.goto("/login");
  const password = page.getByLabel("密码", { exact: true });
  const toggle = page.getByRole("button", { name: "显示密码", exact: true });
  await expect(password).toHaveAttribute("type", "password");
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await toggle.click();
  await expect(password).toHaveAttribute("type", "text");
  // 可见性切换后按钮可访问名同步变为「隐藏密码」，不能继续用旧名称定位。
  const hideToggle = page.getByRole("button", { name: "隐藏密码", exact: true });
  await expect(hideToggle).toHaveAttribute("aria-pressed", "true");
  await expect(hideToggle).toHaveAccessibleName("隐藏密码");
  await hideToggle.click();
  await expect(password).toHaveAttribute("type", "password");
  await expect(page.getByRole("button", { name: "显示密码", exact: true })).toHaveAttribute("aria-pressed", "false");
});

test("提交中禁用整组输入，完成后回到 next 页", async ({ page }) => {
  await mockStats(page);
  await mockEntityApi(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/admin/auth/login", async (route) => {
    await gate;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, token: "e2e-jwt", token_type: "Bearer", expires_in: 43200 }),
    });
  });

  await page.goto("/login?next=%2Foffers");
  await page.getByLabel("用户名").fill("admin");
  await page.getByLabel("密码", { exact: true }).fill("e2e-mock-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();

  await expect(page.getByLabel("用户名")).toBeDisabled();
  await expect(page.getByLabel("密码", { exact: true })).toBeDisabled();
  // Mantine v9 对禁用的 PasswordInput 隐藏可见性切换（.mantine-PasswordInput-visibilityToggle:disabled
  // { display: none }），按钮仍在 DOM 中且为 disabled；用 includeHidden 断言其禁用且不可交互。
  const toggle = page.getByRole("button", { name: "显示密码", exact: true, includeHidden: true });
  await expect(toggle).toBeDisabled();
  await expect(toggle).toBeHidden();

  release();
  await expect(page).toHaveURL(/\/offers$/);
  expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBe("e2e-jwt");
});

test("退出登录 → 清 token 并回 /login", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("admin.token", "e2e-token"));
  // Dashboard 首屏的 `/api/dashboard/bootstrap`、统计、通知与 auth/me 任一未桩都会 401 清 token
  // 并跳登录，与“点击账户菜单”竞争导航。统一用 Dashboard 公共桩覆盖首屏请求。
  await mockDashboardApi(page);
  await mockEntityApi(page);

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "仪表盘", exact: true })).toBeVisible();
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
