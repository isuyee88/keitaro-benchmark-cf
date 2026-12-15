// settings-audit.spec.ts —— #613 设置审计只读视图（本地桩；敏感值不入 DOM；读失败不伪装空）。
import { expect, test, type Page, type Route } from "@playwright/test";

import { mockSettingsApi, seedLocale } from "./helpers";

type AuditStub = { status: number; rows: Array<Record<string, unknown>> | null };

const ROWS = [
  {
    id: 2,
    actor: "admin",
    key: "main",
    changedAt: "2026-11-29T02:00:00.000Z",
    firstSave: false,
    changedFields: ["currency"],
  },
  {
    id: 1,
    actor: "admin",
    key: "system",
    changedAt: "2026-11-29T01:00:00.000Z",
    firstSave: true,
    changedFields: ["archiveRetentionDays"],
  },
];

function installAuditStub(page: Page, stub: AuditStub) {
  return page.route("**/api/admin/settings/audit**", (route: Route) => {
    if (stub.status >= 400) {
      return route.fulfill({
        status: stub.status,
        contentType: "application/json",
        body: JSON.stringify({
          ok: false,
          status: stub.status,
          error: stub.status === 401 ? "unauthorized" : stub.status === 403 ? "forbidden" : "audit query failed",
        }),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, projection: "view", limit: 25, rows: stub.rows ?? [] }),
    });
  });
}

async function open(page: Page, path: string, stub: AuditStub): Promise<() => number> {
  await seedLocale(page);
  let counts = 0;
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  // mockSettingsApi 的 **/api/admin/settings** 也匹配 /settings/audit：必须最后注册 audit 专用桩
  // （LIFO 先运行），否则审计读取会拿到整包 settings。
  await mockSettingsApi(page);
  await installAuditStub(page, stub);
  await page.route("**/api/admin/settings/audit**", (route) => {
    counts += 1;
    return route.fallback();
  });
  await page.goto(path);
  return () => counts;
}

test("#613：System 页入口 → 审计视图展示脱敏字段名（列表/最新优先）", async ({ page }) => {
  await open(page, "/settings/system", { status: 200, rows: ROWS });
  await page.getByTestId("settings-audit-entry").click();
  await expect(page).toHaveURL(/\/settings\/audit/);
  await expect(page.getByTestId("settings-audit-list")).toBeVisible();
  await expect(page.getByTestId("settings-audit-list")).toContainText("currency");
  await expect(page.getByTestId("settings-audit-list")).toContainText("First save");
  await expect(page.getByTestId("settings-audit-list")).toContainText("system");
  // 不暴露值/原始快照：仅字段名；页面不得出现原始 ISO 时间戳以外的载荷值（桩数据无值字段）。
  await expect(page.getByTestId("settings-audit-list")).not.toContainText("2026-11-29T02:00:00.000Z");
});

test("#613：空态（无已记录变更）", async ({ page }) => {
  await open(page, "/settings/audit", { status: 200, rows: [] });
  await expect(page.getByTestId("settings-audit-empty")).toContainText("No settings changes recorded yet");
});

test("#613：3 次受控写入按最新优先呈现（DOM 顺序 = 服务端顺序），区分首存/字段变化", async ({ page }) => {
  const rows = [
    {
      id: 3,
      actor: "admin",
      key: "system",
      changedAt: "2026-11-29T03:00:00.000Z",
      firstSave: false,
      changedFields: ["archiveRetentionDays"],
    },
    {
      id: 2,
      actor: "admin",
      key: "main",
      changedAt: "2026-11-29T02:00:00.000Z",
      firstSave: false,
      changedFields: ["currency"],
    },
    {
      id: 1,
      actor: "ops",
      key: "main",
      changedAt: "2026-11-29T01:00:00.000Z",
      firstSave: true,
      changedFields: [],
    },
  ];
  await open(page, "/settings/audit", { status: 200, rows });
  const list = page.getByTestId("settings-audit-list");
  await expect(list).toBeVisible();
  const items = list.locator("li");
  await expect(items).toHaveCount(3);
  // 最新优先：首行是 id=3（字段变化，非首存），末行是 id=1（首存，无字段差异）。
  await expect(items.nth(0)).toContainText("archiveRetentionDays");
  await expect(items.nth(0)).not.toContainText("First save");
  await expect(items.nth(1)).toContainText("currency");
  await expect(items.nth(1)).toContainText("main");
  await expect(items.nth(2)).toContainText("First save");
  await expect(items.nth(2)).toContainText("ops");
});

test("#613：读失败不伪装空，Retry 后恢复", async ({ page }) => {
  const stub: AuditStub = { status: 500, rows: null };
  await open(page, "/settings/audit", stub);
  await expect(page.getByTestId("settings-audit-empty")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("500");
  // 恢复成功后重试可见数据。
  stub.status = 200;
  stub.rows = ROWS;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(page.getByTestId("settings-audit-list")).toBeVisible();
  await expect(page.getByTestId("settings-audit-list")).toContainText("currency");
});

test("#613：无权（403）与服务器一致拒绝，不显示空态", async ({ page }) => {
  await open(page, "/settings/audit", { status: 403, rows: null });
  await expect(page.getByTestId("settings-audit-empty")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("forbidden");
});

// #613 深链冷启动：不预载完整 GET /api/admin/settings（其响应含 postback.key），
// 审计视图独立渲染；完整 settings 请求必须为 0。
async function openCold(page: Page, stub: AuditStub): Promise<{ fullSettings: () => number }> {
  let fullSettings = 0;
  await page.route("**/api/admin/auth/me**", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  // 数据桩先注册；最后注册的完整 settings 拦截器 LIFO 先运行：audit 路径 fallback 到数据桩，其余拒绝。
  await installAuditStub(page, stub);
  await page.route("**/api/admin/settings**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.includes("/audit")) return route.fallback();
    fullSettings += 1;
    return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ ok: false }) });
  });
  await page.goto("/settings/audit");
  return { fullSettings: () => fullSettings };
}

test("#613：cold /settings/audit 只发投影请求，完整 settings（含 postback.key）为 0", async ({ page }) => {
  const { fullSettings } = await openCold(page, { status: 200, rows: ROWS });
  await expect(page.getByTestId("settings-audit-list")).toBeVisible();
  await expect(page.getByTestId("settings-audit-list")).toContainText("currency");
  expect(fullSettings()).toBe(0);
});

test("#613：cold deep-link 独立 403 错误，不被完整 settings 失败遮蔽", async ({ page }) => {
  const { fullSettings } = await openCold(page, { status: 403, rows: null });
  await expect(page.getByTestId("settings-audit-empty")).toHaveCount(0);
  await expect(page.getByRole("alert")).toContainText("forbidden");
  expect(fullSettings()).toBe(0);
});

// #613 P1（security 复核）——同文档身份切换（真实壳层 Account→Sign out→Login member）。
// 复用审计镜像 audit-session-review.mjs 已验证方法：仅启动一次整页导航；真实 Authorization 区分身份；
// 覆盖「管理员查询已完成」与「管理员查询仍在途」；加载/403 前后旧身份标记 DOM 0、无完整 settings 请求、
// 在途管理员请求在切换时被 Abort。
const ADMIN_TOKEN = "e2e-token"; // playwright.config storageState 注入的本地会话 token
const MEMBER_TOKEN = "member-token";
const AUDIT_MARKER = "ORDINAL15_AUDIT_SESSION_MARKER";

for (const inflight of [false, true]) {
  test(`#613 P1（${inflight ? "管理员请求在途" : "管理员查询已完成"}）：同文档换身份旧标记 0、成员 403`, async ({
    page,
  }) => {
    let releaseAdmin: () => void = () => {};
    const adminGated = new Promise<void>((resolve) => {
      releaseAdmin = resolve;
    });
    let releaseMember: () => void = () => {};
    const memberGated = new Promise<void>((resolve) => {
      releaseMember = resolve;
    });
    let switched = false;
    let navigations = 0;
    let loginCount = 0;
    let memberAuditCount = 0;
    let fullSettings = 0;
    let adminAbortAtSwitch = 0;
    page.on("request", (request) => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) navigations++;
    });
    page.on("requestfailed", (request) => {
      if (
        switched &&
        new URL(request.url()).pathname === "/api/admin/settings/audit" &&
        request.headers().authorization === `Bearer ${ADMIN_TOKEN}`
      )
        adminAbortAtSwitch++;
    });
    await page.route("**/api/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) }),
    );
    await page.route("**/api/admin/settings", (route) => {
      fullSettings += 1;
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    });
    await page.route("**/api/admin/auth/login", (route) => {
      const body = (route.request().postDataJSON() ?? {}) as { username?: string };
      expect(body.username).toBe("fixture-member");
      loginCount += 1;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, token: MEMBER_TOKEN }),
      });
    });
    await page.route("**/api/admin/settings/audit**", async (route) => {
      const auth = route.request().headers().authorization;
      if (auth === `Bearer ${MEMBER_TOKEN}`) {
        memberAuditCount += 1;
        await memberGated;
        await route
          .fulfill({
            status: 403,
            contentType: "application/json",
            body: JSON.stringify({ ok: false, status: 403, error: "forbidden" }),
          })
          .catch(() => {});
        return;
      }
      if (auth !== `Bearer ${ADMIN_TOKEN}`) {
        await route
          .fulfill({ status: 401, contentType: "application/json", body: JSON.stringify({ ok: false, status: 401 }) })
          .catch(() => {});
        return;
      }
      if (inflight) await adminGated;
      await route
        .fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            ok: true,
            projection: "view",
            limit: 25,
            rows: [
              {
                id: 9,
                actor: AUDIT_MARKER,
                key: "main",
                changedAt: "2026-11-29T03:00:00.000Z",
                firstSave: false,
                changedFields: ["currency"],
              },
            ],
          }),
        })
        .catch(() => {});
    });
    try {
      await page.goto("/settings/audit");
      if (!inflight) await expect(page.getByText(AUDIT_MARKER, { exact: true })).toBeVisible();
      // 真实壳层退出：Account → Sign out（SPA 导航，不重建 QueryClient）。
      await page.getByRole("button", { name: /^(Account|账户)$/ }).click();
      switched = true;
      await page.getByRole("menuitem", { name: /^(Sign out|退出登录)$/ }).click();
      await expect(page).toHaveURL(/\/login/);
      expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBeNull();

      // 旧标记 DOM 追踪（MutationObserver）——切换后任意重挂载都不得出现旧身份标记。
      await page.evaluate((marker) => {
        const trace = { markerCount: 0 };
        (window as any).__auditSessionTrace = trace;
        const contains = (node: Node | null) => !!node && (node.textContent || "").includes(marker);
        const snap = () => {
          if (contains(document.body)) trace.markerCount++;
        };
        new MutationObserver((entries) => {
          for (const entry of entries) {
            if ([...entry.addedNodes].some(contains) || (entry.type === "characterData" && contains(entry.target)))
              trace.markerCount++;
          }
          snap();
        }).observe(document.body, { subtree: true, childList: true, characterData: true });
        snap();
        history.pushState(
          { ...(history.state || {}), idx: (history.state?.idx ?? 0) + 1 },
          "",
          "/login?next=%2Fsettings%2Faudit",
        );
        window.dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
      }, AUDIT_MARKER);

      // 真实登录（成员，无 settings 权限）。
      await page.locator('input[autocomplete="username"]').fill("fixture-member");
      await page.locator('input[autocomplete="current-password"]').fill("fixture-password");
      await page.locator('form button[type="submit"]').click();
      await expect(page).toHaveURL(/\/settings\/audit/);
      expect(await page.evaluate(() => localStorage.getItem("admin.token"))).toBe(MEMBER_TOKEN);

      // 加载态/403：旧标记不得出现；释放在途管理员请求与成员 403。
      await expect(page.getByText("Loading…", { exact: true })).toBeVisible();
      await expect(page.getByTestId("settings-audit-list")).toHaveCount(0);
      releaseAdmin();
      releaseMember();
      await expect(page.getByRole("alert")).toContainText("forbidden");
      await expect(page.getByTestId("settings-audit-list")).toHaveCount(0);
      const trace = await page.evaluate(() => (window as any).__auditSessionTrace.markerCount as number);
      expect(trace).toBe(0);
      await expect(page.getByText(AUDIT_MARKER, { exact: true })).toHaveCount(0);
      expect(navigations).toBe(1);
      expect(loginCount).toBe(1);
      expect(fullSettings).toBe(0);
      expect(memberAuditCount).toBeGreaterThanOrEqual(1);
      if (inflight) expect(adminAbortAtSwitch).toBeGreaterThanOrEqual(1);
    } finally {
      releaseAdmin();
      releaseMember();
    }
  });
}
