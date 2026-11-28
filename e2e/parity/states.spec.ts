import { test, expect, type Page } from "@playwright/test";

import { mockBrandingApi } from "../helpers";
import { hideMotion, mockParityApi, stabilize } from "./fixtures";

// M6.5 PA-7：六态证据（空 / 载 / 错 / 无权限 / 禁用 / 保存中）。
// 每态都断言可见文本或角色，不靠“截图看起来没白屏”。
const SHOT = { maxDiffPixelRatio: 0.015, animations: "disabled" as const, caret: "hide" as const };
const REMOTE = !!process.env.PLAYWRIGHT_BASE_URL;

function collection(name: string) {
  return new RegExp(`/api/admin/${name}(\\?.*)?$`);
}

async function blankList(page: Page, name: string): Promise<void> {
  await page.route(collection(name), (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [], limit: 200, offset: 0 }),
    }),
  );
}

test.describe("M6.5 PA-7 六态", () => {
  for (const name of ["campaigns", "offers"]) {
    test(`空态：${name} 无数据时显示可见空态文案`, async ({ page }) => {
      await mockParityApi(page);
      // 后注册的 route 优先：覆盖 fixture 的实体列表为 0 行。
      await blankList(page, name);
      await stabilize(page);
      await page.goto(`/${name}`);
      await hideMotion(page);
      await expect(page.getByTestId(`object-list-${name}`)).toBeVisible();
      await expect(page.getByTestId("entity-empty")).toHaveText(name === "campaigns" ? /No data|暂无数据/ : "No data");
      await expect(page.getByTestId("entity-empty")).toBeVisible();
      if (!REMOTE) await expect(page).toHaveScreenshot(`state-empty-${name}.png`, { ...SHOT, fullPage: true });
    });

    test(`载入态：${name} 请求挂起时显示 Loading…`, async ({ page }) => {
      await mockParityApi(page);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(collection(name), async (r) => {
        await gate;
        await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) });
      });
      await stabilize(page);
      await page.goto(`/${name}`);
      await hideMotion(page);
      await expect(page.getByText("Loading…")).toBeVisible();
      if (!REMOTE) await expect(page).toHaveScreenshot(`state-loading-${name}.png`, { ...SHOT, fullPage: true });
      release();
    });

    test(`错误态：${name} 500 显示本地化提示与重试`, async ({ page }) => {
      await mockParityApi(page);
      await page.route(collection(name), (r) =>
        r.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, error: "d1 unavailable" }),
        }),
      );
      await stabilize(page);
      await page.goto(`/${name}`);
      await hideMotion(page);
      const alert = page.getByTestId("query-error-list");
      await expect(alert).toBeVisible();
      await expect(alert).toContainText("列表加载失败");
      await expect(alert).not.toContainText("d1 unavailable");
      await expect(alert.getByRole("button", { name: "重试", exact: true })).toBeVisible();
      if (!REMOTE) await expect(page).toHaveScreenshot(`state-error-${name}.png`, { ...SHOT, fullPage: true });
    });
  }

  test("无权限态：401 清 token 并跳登录页", async ({ page }) => {
    // 登录页会请求公开品牌配置，单独桩掉，避免打真实 preview。
    await mockBrandingApi(page);
    await page.route(collection("campaigns"), (r) =>
      r.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, status: 401, error: "unauthorized" }),
      }),
    );
    await stabilize(page);
    await page.goto("/campaigns");
    await hideMotion(page);
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByRole("heading", { name: "管理员登录", exact: true })).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBeNull();
    if (!REMOTE) await expect(page).toHaveScreenshot("state-unauthorized-login.png", { ...SHOT, fullPage: true });
  });

  test("禁用态：Integrations Add account 禁用且给出原因", async ({ page }) => {
    await mockParityApi(page);
    await stabilize(page);
    await page.goto("/integrations/google-ads");
    await hideMotion(page);
    const add = page.getByRole("button", { name: "Add account", exact: true });
    await expect(add).toBeDisabled();
    await expect(add).toHaveAttribute("title", /not implemented/);
    await expect(page.locator("input[aria-label='Search account']")).toBeDisabled();
    if (!REMOTE) await expect(page).toHaveScreenshot("state-disabled-integration.png", { ...SHOT, fullPage: true });
  });

  test("保存中态：PUT 挂起时 Save 变 Saving… 且禁用", async ({ page }) => {
    await mockParityApi(page);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/admin/settings**", async (r) => {
      if (r.request().method() !== "PUT") return r.fallback();
      await gate;
      await r.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, key: "main", value: {} }),
      });
    });
    await stabilize(page);
    await page.goto("/settings/main");
    await hideMotion(page);
    await page.locator("#settings-landing-path").fill("lander-v2");
    const save = page.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeEnabled();
    await save.click();
    const saving = page.getByRole("button", { name: "Saving…", exact: true });
    await expect(saving).toBeVisible();
    await expect(saving).toBeDisabled();
    if (!REMOTE) await expect(page).toHaveScreenshot("state-saving-settings.png", { ...SHOT, fullPage: true });
    release();
  });
});
