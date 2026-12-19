import { expect, test, type Page } from "@playwright/test";

import { mockSettingsApi } from "./helpers";

// #1546：ApiKeysModal 一次性明文 key 保护（未复制关闭确认 / IME Enter / 错误互斥 / 剪贴板失败可见）。
// 固定 en-US 文案断言；凭证接口全部 route-mock，成功/失败路径都不触达真实 D1。

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("i18nextLng", "en-US"));
});

interface KeyRow {
  id: number;
  name: string;
  keyPrefix: string;
  status: "active" | "revoked";
  createdAt: string;
  revokedAt: string | null;
}

interface KeysFixtureState {
  keys: KeyRow[];
  creates: Array<{ name: string }>;
  revokes: number[];
  failCreate: boolean;
  failRevoke: boolean;
  failList: boolean;
}

async function openApiKeys(page: Page, clipboard: "ok" | "fail" = "ok", options: { failList?: boolean } = {}) {
  await page.addInitScript((mode: string) => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: (text: string) => {
          (window as unknown as { __copied?: string }).__copied = text;
          return mode === "fail" ? Promise.reject(new Error("Clipboard permission denied")) : Promise.resolve();
        },
      },
    });
  }, clipboard);
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({ json: { ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 } }),
  );
  const state: KeysFixtureState = {
    keys: [
      {
        id: 1,
        name: "Existing key",
        keyPrefix: "sk_live_old1",
        status: "active",
        createdAt: "2026-11-01T00:00:00.000Z",
        revokedAt: null,
      },
      {
        id: 2,
        name: "Retired key",
        keyPrefix: "sk_live_old2",
        status: "revoked",
        createdAt: "2026-10-01T00:00:00.000Z",
        revokedAt: "2026-10-15T00:00:00.000Z",
      },
    ],
    creates: [],
    revokes: [],
    failCreate: false,
    failRevoke: false,
    failList: options.failList ?? false,
  };
  await page.route("**/api/admin/users", (route) =>
    route.fulfill({
      json: { ok: true, users: [{ id: 1, username: "admin", role: "administrator", permissions: {}, apiKeyCount: 1 }] },
    }),
  );
  await page.route("**/api/admin/users/1/api-keys**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET") {
      if (state.failList)
        return route.fulfill({ status: 503, json: { ok: false, error: "API keys temporarily unavailable" } });
      return route.fulfill({ json: { ok: true, apiKeys: state.keys } });
    }
    if (request.method() === "POST" && path.endsWith("/api-keys")) {
      const body = request.postDataJSON() as { name: string };
      state.creates.push(body);
      if (state.failCreate)
        return route.fulfill({ status: 503, json: { ok: false, error: "Key creation temporarily unavailable" } });
      const created: KeyRow = {
        id: 10 + state.creates.length,
        name: body.name,
        keyPrefix: "sk_live_new",
        status: "active",
        createdAt: "2026-12-15T00:00:00.000Z",
        revokedAt: null,
      };
      state.keys = [created, ...state.keys];
      return route.fulfill({ status: 201, json: { ok: true, apiKey: created, raw: "sk_live_once_secret_value" } });
    }
    if (request.method() === "POST" && path.endsWith("/revoke")) {
      const keyId = Number(path.split("/").at(-2));
      state.revokes.push(keyId);
      if (state.failRevoke)
        return route.fulfill({ status: 503, json: { ok: false, error: "Revoke temporarily unavailable" } });
      state.keys = state.keys.map((key) =>
        key.id === keyId ? { ...key, status: "revoked" as const, revokedAt: "2026-12-15T00:00:01.000Z" } : key,
      );
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ status: 404, json: { ok: false, error: "not found" } });
  });
  await mockSettingsApi(page);
  await page.goto("/users");
  await page.getByTestId("manage-api-keys-1").click();
  await expect(page.getByTestId("api-keys-modal")).toBeVisible();
  return state;
}

/** 未复制确认弹窗（close / dismiss 共用同一标题，文案与确认按钮不同）。 */
function leaveDialog(page: Page) {
  return page.getByRole("dialog", { name: "API key not copied", exact: true });
}

test("#1546 API key 名称可访问标签、IME 组合输入 Enter 不误创建、错误成功互斥", async ({ page }) => {
  const state = await openApiKeys(page);
  const nameInput = page.getByLabel("Key name", { exact: true });
  await expect(nameInput).toBeVisible();

  // IME 组合输入（如中文输入法选词）期间按 Enter 只确认候选词，不得创建 key。
  await nameInput.fill("CI key");
  await nameInput.evaluate((element) => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true }));
  });
  await page.waitForTimeout(150);
  expect(state.creates).toEqual([]);
  await expect(page.getByTestId("api-key-raw")).toHaveCount(0);

  // 创建失败：错误 role=alert 可见，输入保留，明文不出现。
  state.failCreate = true;
  await nameInput.press("Enter");
  await expect(page.getByTestId("api-keys-error")).toHaveAttribute("role", "alert");
  await expect(page.getByTestId("api-keys-error")).toContainText("Key creation temporarily unavailable");
  await expect(nameInput).toHaveValue("CI key");
  expect(state.creates).toEqual([{ name: "CI key" }]);
  await expect(page.getByTestId("api-key-raw")).toHaveCount(0);

  // 修复后重试：成功创建清掉旧错误、展示一次性明文；名称输入清空。
  state.failCreate = false;
  await page.getByTestId("api-key-create").click();
  await expect(page.getByTestId("api-key-raw")).toHaveText("sk_live_once_secret_value");
  await expect(page.getByTestId("api-keys-error")).toHaveCount(0);
  await expect(nameInput).toHaveValue("");
  expect(state.creates).toHaveLength(2);
  // 列表刷新后包含新建 key（成功后 onChanged 失效查询重新拉取）。
  await expect(page.getByTestId("api-key-list")).toContainText("CI key");
});

test("#1546 未复制明文 key：遮罩/Esc/Dismiss/关闭均先确认，复制成功后可直接关闭", async ({ page }) => {
  await openApiKeys(page);
  await page.getByLabel("Key name", { exact: true }).fill("Close guard");
  await page.getByTestId("api-key-create").click();
  const raw = page.getByTestId("api-key-raw");
  await expect(raw).toHaveText("sk_live_once_secret_value");

  // 1) 遮罩/点击外部关闭被拦截（取消保留明文）。
  await page.locator(".mantine-Modal-overlay").click({ position: { x: 8, y: 8 } });
  const dialog = leaveDialog(page);
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("api-keys-modal")).toBeVisible();
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).toBeHidden();
  await expect(raw).toBeVisible();

  // 2) Esc 关闭被拦截（取消后停留在弹层，明文仍在）。
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).toBeHidden();
  await expect(raw).toBeVisible();

  // 3) Dismiss 先确认，取消仍保留明文。
  await page.getByTestId("api-key-dismiss").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("confirm-accept")).toHaveText("Discard key");
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).toBeHidden();
  await expect(raw).toBeVisible();

  // 4) 关闭按钮同样先确认，取消不关闭弹层。
  await page.getByTestId("api-keys-close").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("confirm-accept")).toHaveText("Close without copying");
  await dialog.getByTestId("confirm-cancel").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("api-keys-modal")).toBeVisible();

  // 5) 复制成功后关闭不再要求确认。
  await page.getByTestId("api-key-copy").click();
  await expect(page.getByTestId("api-key-copy")).toHaveText("Copied");
  expect(await page.evaluate(() => (window as unknown as { __copied?: string }).__copied)).toBe(
    "sk_live_once_secret_value",
  );
  await page.getByTestId("api-keys-close").click();
  await expect(page.getByTestId("api-keys-modal")).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
});

test("#1546 未复制明文 key：Dismiss 确认后丢弃，关闭确认后关闭弹层", async ({ page }) => {
  const state = await openApiKeys(page);
  await page.getByLabel("Key name", { exact: true }).fill("Discard guard");
  await page.getByTestId("api-key-create").click();
  await expect(page.getByTestId("api-key-raw")).toBeVisible();

  // Dismiss → 确认丢弃：明文消失但弹层与列表仍在。
  await page.getByTestId("api-key-dismiss").click();
  const dialog = leaveDialog(page);
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(page.getByTestId("api-key-raw")).toHaveCount(0);
  await expect(page.getByTestId("api-keys-modal")).toBeVisible();
  expect(state.keys.some((key) => key.name === "Discard guard")).toBe(true);

  // 再创建一把 → 关闭确认放弃 → 弹层关闭；后续可重新打开（列表已含新 key）。
  await page.getByLabel("Key name", { exact: true }).fill("Close guard 2");
  await page.getByTestId("api-key-create").click();
  await expect(page.getByTestId("api-key-raw")).toBeVisible();
  await page.getByTestId("api-keys-close").click();
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("confirm-accept").click();
  await expect(page.getByTestId("api-keys-modal")).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
});

test("#1546 复制失败展示错误并自动选中明文，可手动复制不丢 key", async ({ page }) => {
  await openApiKeys(page, "fail");
  await page.getByLabel("Key name", { exact: true }).fill("Clipboard fail");
  await page.getByTestId("api-key-create").click();
  await expect(page.getByTestId("api-key-raw")).toHaveText("sk_live_once_secret_value");

  await page.getByTestId("api-key-copy").click();
  const copyError = page.getByTestId("api-key-copy-error");
  await expect(copyError).toHaveAttribute("role", "alert");
  await expect(copyError).toContainText("Clipboard permission denied");
  await expect(copyError).toContainText("Ctrl/Cmd+C");
  // 明文仍可见且已被自动选中，用户可直接手动复制。
  await expect(page.getByTestId("api-key-raw")).toBeVisible();
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("sk_live_once_secret_value");
  // 未复制状态下复制按钮仍为 Copy（未被误判为已复制）。
  await expect(page.getByTestId("api-key-copy")).toHaveText("Copy");
  // 关闭仍受确认保护（复制失败不等于已保存）。
  await page.getByTestId("api-keys-close").click();
  await expect(leaveDialog(page)).toBeVisible();
});

test("#1546 撤销 API key：错误 role=alert、成功后清旧错误并刷新状态", async ({ page }) => {
  const state = await openApiKeys(page);
  state.failRevoke = true;
  await page.getByTestId("api-key-revoke-1").click();
  const confirm = page.getByRole("dialog", { name: "Revoke API key", exact: true });
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-accept").click();
  await expect(page.getByTestId("api-keys-error")).toHaveAttribute("role", "alert");
  await expect(page.getByTestId("api-keys-error")).toContainText("Revoke temporarily unavailable");
  await expect(page.getByTestId("api-key-status-1")).toHaveText("active");
  expect(state.revokes).toEqual([1]);

  state.failRevoke = false;
  await page.getByTestId("api-key-revoke-1").click();
  await expect(confirm).toBeVisible();
  await confirm.getByTestId("confirm-accept").click();
  await expect.poll(() => state.revokes.length).toBe(2);
  await expect(page.getByTestId("api-key-status-1")).toHaveText("revoked");
  await expect(page.getByTestId("api-keys-error")).toHaveCount(0);
});

// #1545 残余：ApiKeysModal 关闭入口移入 Modal footer；列表加载失败提供 Retry。
test("#1545 API key 列表加载失败可重试；关闭入口在 footer", async ({ page }) => {
  const state = await openApiKeys(page, "ok", { failList: true });
  await expect(page.getByTestId("api-keys-retry")).toBeVisible();
  await expect(page.getByTestId("api-key-list")).toContainText("API keys temporarily unavailable");
  const close = page.getByTestId("modal-footer").getByTestId("api-keys-close");
  await expect(close).toBeVisible();

  state.failList = false;
  await page.getByTestId("api-keys-retry").click();
  await expect(page.getByTestId("api-key-list")).toContainText("Existing key");
  await expect(page.getByTestId("api-keys-retry")).toHaveCount(0);
  await close.click();
  await expect(page.getByTestId("api-keys-modal")).toHaveCount(0);
});
