import type { Page } from "@playwright/test";

// E2E 公共桩：管理侧实体 API（列表/详情）与本地会话 token。
// 各路由矩阵只需要「页面能渲染且控制台无错」，不做业务断言（CRUD 断言见 crud.spec.ts）。

const ENTITY_RE = /\/api\/admin\/(offers|campaigns|flows|landings|sources|networks|domains)(\?[^/]*)?$/;
const ENTITY_ITEM_RE = /\/api\/admin\/(offers|campaigns|flows|landings|sources|networks|domains)\/([^/?]+)$/;

export async function mockEntityApi(page: Page): Promise<void> {
  await page.route(ENTITY_ITEM_RE, async (route) => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/");
    const id = decodeURIComponent(parts[parts.length - 1]);
    const method = route.request().method();
    if (method === "DELETE") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, deleted: true }) });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, row: { id, name: "demo", hostname: "demo.example.com", created_at: "", updated_at: "" } }),
    });
  });
  await page.route(ENTITY_RE, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) });
  });
}

export const E2E_TOKEN = "e2e-token";
