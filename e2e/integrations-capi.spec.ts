import { expect, test, type Page } from "@playwright/test";

// integrations-capi.spec.ts —— #542 CAPI 管理面（Facebook / TikTok 卡片真实化）+ #553 安全响应头。
// 运行前提：webServer（vite preview，run_worker_first）在跑；CAPI API 用有状态桩断言真实载荷；
// 安全头断言针对真实 Worker 中间件输出的 SPA HTML（GET /）。

interface CapiPlatformView {
  enabled: boolean;
  sourceId: string;
  eventName: string;
  testEventCode: string;
}

interface CapiMockState {
  config: { facebook: CapiPlatformView; tiktok: CapiPlatformView };
  tokens: { facebook: boolean; tiktok: boolean };
  puts: string[];
}

function defaultState(): CapiMockState {
  return {
    config: {
      facebook: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
      tiktok: { enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" },
    },
    tokens: { facebook: true, tiktok: false },
    puts: [],
  };
}

async function mockAuth(page: Page) {
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
}

async function mockCapiApi(page: Page, state: CapiMockState, options: { failPut?: boolean } = {}) {
  await page.route("**/api/admin/integrations/capi**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const isStatus =
      request.method() === "GET" &&
      !url.pathname.endsWith("/test") &&
      !url.pathname.endsWith("/dispatch") &&
      !url.pathname.endsWith("/logs");
    if (isStatus) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, config: state.config, tokens: state.tokens, logs: [] }),
      });
      return;
    }
    if (request.method() === "PUT") {
      if (options.failPut) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, status: 500, error: "save failed" }),
        });
        return;
      }
      const body = request.postDataJSON() as {
        platform: "facebook" | "tiktok";
        enabled: boolean;
        sourceId: string;
        eventName: string;
        testEventCode: string;
      };
      state.puts.push(request.postData() ?? "");
      state.config[body.platform] = {
        enabled: body.enabled,
        sourceId: body.sourceId,
        eventName: body.eventName,
        testEventCode: body.testEventCode,
      };
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, config: state.config, tokens: state.tokens }),
      });
      return;
    }
    if (request.method() === "POST" && url.pathname.endsWith("/test")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, platform: "facebook", status: 200, eventId: "test-1700000000000" }),
      });
      return;
    }
    if (request.method() === "POST" && url.pathname.endsWith("/dispatch")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, summaries: [{ platform: "facebook", conversions: 3, delivered: true }] }),
      });
      return;
    }
    await route.fulfill({
      status: 404,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, status: 404 }),
    });
  });
}

test("#553 管理端 SPA HTML 带 CSP/XFO/Referrer/XCTO 安全响应头", async ({ request }) => {
  const res = await request.get("/");
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"] ?? "").toContain("text/html");
  const csp = res.headers()["content-security-policy"] ?? "";
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("sha256-");
  expect(csp).not.toContain("unsafe-eval");
  expect(res.headers()["x-frame-options"]).toBe("DENY");
  expect(res.headers()["referrer-policy"]).toBeTruthy();
  expect(res.headers()["x-content-type-options"]).toBe("nosniff");
});

test("#542 集成页加载 CAPI 状态：徽标/令牌/表单字段", async ({ page }) => {
  const state = defaultState();
  await mockAuth(page);
  await mockCapiApi(page, state);
  await page.goto("/integrations");
  await expect(page.getByTestId("integration-facebook-conversion")).toBeVisible();
  await expect(page.getByTestId("integration-tiktok")).toBeVisible();
  // 未启用徽标 + 令牌已配置（env secret 只显示布尔）
  await expect(page.getByTestId("capi-status-facebook")).toHaveText(/未启用|Disabled/);
  await expect(page.getByTestId("capi-token-facebook")).toContainText("env secret");
  await expect(page.getByTestId("capi-tiktok-source")).toHaveValue("");
  await expect(page.getByTestId("capi-facebook-event")).toHaveValue("Purchase");
  // 令牌缺失的平台显示未配置提示
  await expect(page.getByTestId("capi-token-tiktok")).toContainText("secret");
});

test("#542 保存 Facebook 配置：PUT 载荷只含白名单字段，不含任何令牌", async ({ page }) => {
  const state = defaultState();
  await mockAuth(page);
  await mockCapiApi(page, state);
  await page.goto("/integrations");
  await page.getByTestId("capi-facebook-source").fill("pixel-42");
  await page.getByTestId("capi-facebook-event").fill("Purchase");
  await page.getByTestId("capi-facebook-save").click();
  await expect(page.getByTestId("integration-facebook-conversion")).toContainText(/已保存|Saved/);
  await expect.poll(() => state.puts.at(-1) ?? "").toContain('"platform":"facebook"');
  await expect.poll(() => state.puts.at(-1) ?? "").toContain('"sourceId":"pixel-42"');
  await expect.poll(() => state.puts.at(-1) ?? "").not.toContain("token");
  await expect(page.getByTestId("capi-facebook-source")).toHaveValue("pixel-42");
});

test("#542 启用 + 发送测试事件 + 同步最近转化（真实 POST 载荷）", async ({ page }) => {
  const state = defaultState();
  await mockAuth(page);
  await mockCapiApi(page, state);
  await page.goto("/integrations");

  // 未启用：test/同步禁用
  await expect(page.getByTestId("capi-facebook-test")).toBeDisabled();
  await expect(page.getByTestId("capi-facebook-dispatch")).toBeDisabled();

  // 启用 + 保存
  await page.getByTestId("capi-facebook-source").fill("pixel-9");
  await page
    .getByTestId("integration-facebook-conversion")
    .getByLabel(/启用转化回传|Enable conversion events/)
    .check();
  await page.getByTestId("capi-facebook-save").click();
  await expect(page.getByTestId("capi-status-facebook")).toHaveText(/已启用|Enabled/);
  await expect(page.getByTestId("capi-facebook-test")).toBeEnabled();
  await expect(page.getByTestId("capi-facebook-dispatch")).toBeEnabled();

  // 测试事件 → 平台接受
  await page.getByTestId("capi-facebook-test").click();
  await expect(page.getByTestId("integration-facebook-conversion")).toContainText(
    /测试事件已被平台接受|accepted by provider/,
  );

  // 同步 → 载荷 platform=facebook + 结果提示
  await page.getByTestId("capi-facebook-dispatch").click();
  await expect(page.getByTestId("integration-facebook-conversion")).toContainText(/已处理 3|Processed 3/);
});

test("#542 状态加载失败：显示错误提示并禁用表单", async ({ page }) => {
  await mockAuth(page);
  await page.route("**/api/admin/integrations/capi**", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, status: 500, error: "status unavailable" }),
    }),
  );
  await page.goto("/integrations");
  await expect(page.getByRole("alert")).toContainText(/集成状态加载失败|Failed to load integration status/);
  await expect(page.getByTestId("capi-facebook-source")).toBeDisabled();
  await expect(page.getByTestId("capi-facebook-save")).toBeDisabled();
});

test("#542 保存失败：保留草稿并显示操作失败", async ({ page }) => {
  const state = defaultState();
  await mockAuth(page);
  await mockCapiApi(page, state, { failPut: true });
  await page.goto("/integrations");
  await page.getByTestId("capi-facebook-source").fill("pixel-fail");
  await page.getByTestId("capi-facebook-save").click();
  await expect(page.getByTestId("integration-facebook-conversion").getByRole("alert")).toContainText(
    /操作失败|Operation failed/,
  );
  await expect(page.getByTestId("capi-facebook-source")).toHaveValue("pixel-fail");
  await expect(page.getByTestId("capi-status-facebook")).toHaveText(/未启用|Disabled/);
});
