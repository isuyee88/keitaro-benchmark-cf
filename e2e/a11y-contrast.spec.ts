import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { mockArchiveApi, mockBrandingApi, mockDashboardApi, mockEntityApi, mockSettingsApi } from "./helpers";

// 节点内对比计算（WCAG sRGB 线性化，与 token-contrast 同式）：e2e 不依赖 web 模块。
function srgbChannel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function contrastOf(rgbA: string, rgbB: string): number {
  const lum = (rgb: string) => {
    const m = rgb.match(/rgb\((\d+), (\d+), (\d+)\)/);
    if (!m) throw new Error(`bad rgb ${rgb}`);
    const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
    return 0.2126 * srgbChannel(r) + 0.7152 * srgbChannel(g) + 0.0722 * srgbChannel(b);
  };
  const la = lum(rgbA);
  const lb = lum(rgbB);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

// #549 A01 五页对比度验收：light/dark 各 5 页 color-contrast=0 + 代表元素 computed 对比 +
// Appearance 5 主题档冒烟。axe 规则限定 color-contrast（原票 serious 口径）。
// 退修：全部页面使用代表性**非空**合成行（实体行/点击行/dashboard recent），
// 等待实际 row 渲染后再 axe/computed——不用空页绿数代替整票。KPI（A02 已独立验收）不在此重复。
//
// ⚠️ 本文件仍有 5 条**真实无障碍缺陷**导致的红（2026-12-10 实测，勿改断言放行；缺陷修好后
// 这些红应自然转绿，并删除本条注记）：
// 1) Dashboard light/soft color-contrast、Recent Clicks 的 soft axe 复核：
//    web/src/components/DashboardChart.tsx:219 图例文字用系列线色当**文本色**（13px normal 需 4.5:1）。
//    light #f5f5f5 底实测：clicks 3.71 / uniques 4.31 / conversions 3.51 / cost 1.64 /
//    revenue 3.31 / profit 2.47 / roi 2.62；soft #ececef 底 3.43/3.98/3.25/1.52/3.06/2.28/2.43。
//    修法：图例文字改 `var(--tc-text)`，保留色块（aria-hidden 方块）继续标识系列色。
// 2) soft /settings/main color-contrast：--tc-muted #6d7174 在 soft --tc-bg #ececef 上仅 4.17:1
//    （web/src/styles.css:12 与 106-121：soft 档未覆盖 --tc-muted）；修法：soft 块补
//    `--tc-muted: #5c6063`（#ececef/#f7f7f9/#e4e4e9 均 ≥4.5）。
// 3) Settings Save 主按钮 computed：web/src/pages/settings/SettingsShell.tsx:61 已改为 Mantine
//    <Button>（默认 filled 主色）→ 前景 #fff on #1d94c4 = 3.45:1，丢失 --tc-on-success 深前景
//    （#65c367 上 8.95:1）。修法：恢复 `className="tc-btn tc-btn-primary min-w-[61px]"`。

// 页面标题锚点 = 默认 locale（zh-CN，playwright.config.ts 固定）：Click log 标题已 i18n 化，
// 渲染值为「点击日志」（原英文 "Clicks log" 锚点是页面双语化前的存量值）。
const FIVE_PAGES: Array<{ path: string; testId?: string; heading?: string }> = [
  { path: "/", heading: "Dashboard" },
  { path: "/campaigns", testId: "object-list-campaigns" },
  { path: "/offers", testId: "object-list-offers" },
  { path: "/reports/clicks", heading: "点击日志" },
  { path: "/settings/main", heading: "Main settings" },
];

async function stubApp(page: Page) {
  await page.route("**/api/runtime/custom-metrics**", (r) => r.fulfill({ json: { ok: true, items: [] } }));
  await page.route("**/api/report/over**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) }),
  );
  await page.route("**/api/report/group**", (r) =>
    r.fulfill({ json: { ok: true, dims: ["flowId"], rows: [], has_more: false } }),
  );
  await page.route("**/api/stats/summary**", (r) =>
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
  // 代表性非空点击行注册见 stubApp 末尾（helpers 之后，后注册优先）；此处无早注册空桩。
  await page.route("**/api/admin/conversions**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [], next_before: null, next_before_id: null }),
    }),
  );
  await page.route("**/api/admin/exports**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, limit: 100, rows: [] }),
    }),
  );
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await page.route("**/api/admin/users", (r) => r.fulfill({ json: { ok: true, users: [] } }));
  await page.route("**/api/health", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, status: "ok", environment: "test", db: "ok", version: "0.1.0" }),
    }),
  );
  await page.route("**/api/admin/flows/*/monitoring-tasks", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, tasks: [] }) }),
  );
  await page.route("**/api/admin/landings/*/zip", (r) => r.fulfill({ json: { ok: true, zip: null } }));
  await mockSettingsApi(page);
  await mockBrandingApi(page);
  await mockArchiveApi(page);
  await mockEntityApi(page);
  await mockDashboardApi(page);
  // 后注册优先：非空合成行覆盖 helpers 的空 rows 桩，且按各自页面契约形状提供。
  // Dashboard 自 dashboard-bootstrap 起改为单请求聚合（/api/dashboard/bootstrap?include_recent=1），
  // recent 行由该响应的 recent 段承载；helpers 的 recent.rows=[] 桩会让首页显示 “No data”，
  // 因此这里按 RawSection<RawClickPage> 形状覆写 recent（clickId/ts/campaignId/offerId/os/browser/ip）。
  const RECENT_CLICK_ROW = {
    clickId: "original-click-uuid-1",
    id: "original-click-uuid-1",
    ts: "2026-11-28T00:00:00Z",
    created_at: "2026-11-28T00:00:00Z",
    campaignId: "camp-a1",
    campaign_id: "camp-a1",
    offerId: "off-a1",
    offer_id: "off-a1",
    os: "Windows",
    browser: "Chrome",
    ip: "203.0.113.7",
    country: "US",
    requestContext: { ip: "203.0.113.7" },
  };
  await page.route("**/api/dashboard/bootstrap**", (r) => {
    const url = new URL(r.request().url());
    const since = url.searchParams.get("since_iso") ?? "2026-11-01T00:00:00Z";
    const dims = (url.searchParams.get("dims") ?? "")
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean);
    const panels = Object.fromEntries(dims.map((dim) => [dim, { ok: true, data: { ok: true, dim, since, rows: [] } }]));
    r.fulfill({
      json: {
        ok: true,
        since,
        bucket: url.searchParams.get("bucket") ?? "hour",
        series: { ok: true, data: { ok: true, since, rows: [] } },
        panels,
        recent: { ok: true, data: { ok: true, since, limit: 10, rows: [RECENT_CLICK_ROW], next_before: null } },
        campaigns: { ok: true, data: { rows: [], truncated: false } },
      },
    });
  });
  // Clicks 日志页（/reports/clicks）仍走 /api/admin/clicks；字段同时满足两页契约，
  // 缺失字段由页面以 “—” 兜底（id/created_at/next_before 兼容）。
  await page.route("**/api/admin/clicks**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        rows: [RECENT_CLICK_ROW],
        has_more: false,
        next_before: null,
      }),
    }),
  );
  await page.route("**/api/admin/campaigns?**", (r) =>
    r.fulfill({
      json: {
        ok: true,
        rows: [{ id: "camp-a1", name: "Demo Campaign One", state: "active", created_at: "2026-11-28T00:00:00Z" }],
        limit: 200,
        offset: 0,
        total: 1,
      },
    }),
  );
  await page.route("**/api/admin/offers?**", (r) =>
    r.fulfill({
      json: {
        ok: true,
        rows: [{ id: "off-a1", name: "Demo Offer One", currency: "USD", payout: 12.5, status: "active" }],
        limit: 200,
        offset: 0,
        total: 1,
      },
    }),
  );
}

/** 等待每个页面的实际数据行渲染（空页绿数不作整票验收）。 */
async function expectDataRows(page: Page, path: string) {
  if (path === "/") await expect(page.getByTestId("recent-clicks")).toContainText("original-click-uuid-1");
  else if (path === "/campaigns")
    await expect(page.getByRole("link", { name: "Demo Campaign One", exact: true })).toBeVisible();
  else if (path === "/offers") await expect(page.getByText("Demo Offer One", { exact: true })).toBeVisible();
  else if (path === "/reports/clicks") await expect(page.getByText("original-click-uuid-1")).toBeVisible();
}

async function openPage(page: Page, item: (typeof FIVE_PAGES)[number], theme: "light" | "soft" | "dark" | "dark-hc") {
  await stubApp(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript((t) => localStorage.setItem("tc-theme", t), theme);
  await page.goto(item.path);
  if (item.testId) await expect(page.getByTestId(item.testId)).toBeVisible();
  else await expect(page.getByRole("heading", { name: item.heading!, exact: true })).toBeVisible();
  // Settings·Main：等表单挂载（Save 按钮/运行时提示）后再扫 axe，避免扫描落在
  // 设置 bundle 尚未渲染完的瞬态（偶发对比度假阳性从一开始就与数据行等待一致）。
  if (item.path === "/settings/main") await expect(page.getByTestId("settings-save")).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
  await expectDataRows(page, item.path);
}

test.describe("#549 A01 五页 color-contrast（axe，serious 归 0）", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  // 四解析主题全覆盖（原票浅/深 + A01 评审补 soft/dark-hc）：每主题 5 页，每页等待
  // 真实数据行渲染后再扫，避免空页绿数；axe 规则限定 color-contrast。
  for (const theme of ["light", "soft", "dark", "dark-hc"] as const) {
    for (const item of FIVE_PAGES) {
      test(`${theme}: ${item.path} color-contrast violations = 0`, async ({ page }) => {
        await openPage(page, item, theme);
        const results = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
        const violations = results.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
        expect(
          violations.map((v) => ({ id: v.id, nodes: v.nodes.length, targets: v.nodes.map((n) => n.target) })),
          `${theme} ${item.path} color-contrast`,
        ).toEqual([]);
      });
    }
  }
});

test.describe("#549 A01 代表元素 computed 对比（实际消费样本）", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("Settings Save 主按钮使用 --tc-on-success 深前景（原白字 2.20 不达标）", async ({ page }) => {
    await openPage(page, { path: "/settings/main", heading: "Main settings" }, "light");
    const save = page.getByTestId("settings-save");
    await expect(save).toBeVisible();
    // 初始 disabled（未 dirty）时禁用样式不反映正常状态配色：先真实编辑字段使 Save 启用。
    await page.locator("#settings-landing-path").fill("landings");
    await expect(save).toBeEnabled();
    await expect(save).toHaveCSS("background-color", "rgb(101, 195, 103)");
    const css = await save.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { color: cs.color, backgroundColor: cs.backgroundColor };
    });
    // #0b0b0c = rgb(11,11,12)；#65c367 = rgb(101,195,103)；深前景对比 ≈8.95:1
    expect(css.color).toBe("rgb(11, 11, 12)");
    expect(css.backgroundColor).toBe("rgb(101, 195, 103)");
  });

  test("Campaigns 名称链接（.tc-link 消费者）使用 #1565c0", async ({ page }) => {
    await openPage(page, { path: "/campaigns", testId: "object-list-campaigns" }, "light");
    const link = page.getByRole("link", { name: "Demo Campaign One", exact: true });
    await expect(link).toBeVisible();
    const color = await link.evaluate((el) => getComputedStyle(el).color);
    expect(color).toBe("rgb(21, 101, 192)"); // #1565c0
  });

  test("Settings 帮助链接（.tc-link 消费者）使用 #1565c0", async ({ page }) => {
    await openPage(page, { path: "/settings/main", heading: "Main settings" }, "light");
    const help = page.getByTestId("settings-help");
    await expect(help).toBeVisible();
    const color = await help.evaluate((el) => getComputedStyle(el).color);
    expect(color).toBe("rgb(21, 101, 192)");
  });

  test("弱文字 hint（--tc-text-muted 消费者）使用 #595d62", async ({ page }) => {
    await openPage(page, { path: "/settings/main", heading: "Main settings" }, "light");
    const hint = page.getByTestId("settings-runtime-note");
    await expect(hint).toBeVisible();
    const color = await hint.evaluate((el) => getComputedStyle(el).color);
    expect(color).toBe("rgb(89, 93, 98)"); // #595d62
  });
  test("桌面搜索 ::placeholder 真实 computed 颜色 on 顶栏输入底 ≥4.5（普通文字口径）", async ({ page }) => {
    await openPage(page, { path: "/", heading: "Dashboard" }, "light");
    const input = page.getByRole("combobox", { name: "全局搜索" });
    await expect(input).toBeVisible();
    const cs = await input.evaluate((el) => {
      const s = getComputedStyle(el);
      return { placeholder: getComputedStyle(el, "::placeholder").color, background: s.backgroundColor };
    });
    // #b2b6ba = rgb(178,182,186)；#424242 = rgb(66,66,66)
    expect(cs.placeholder).toBe("rgb(178, 182, 186)");
    expect(cs.background).toBe("rgb(66, 66, 66)");
    expect(contrastOf(cs.placeholder, cs.background)).toBeGreaterThanOrEqual(4.5);
  });
  test("Recent Clicks 标题四主题 computed ≥4.5（soft 原 4.32:1，soft axe 复核 0 serious）", async ({ page }) => {
    for (const theme of ["light", "soft", "dark", "dark-hc"] as const) {
      await openPage(page, { path: "/", heading: "Dashboard" }, theme);
      const heading = page.getByRole("heading", { name: "Recent Clicks", exact: true });
      await expect(heading).toBeVisible();
      await expect(page.getByTestId("recent-clicks")).toContainText("original-click-uuid-1");
      const cs = await heading.evaluate((el) => {
        const s = getComputedStyle(el);
        return { color: s.color, background: s.backgroundColor };
      });
      expect(
        contrastOf(cs.color, cs.background),
        `${theme} Recent Clicks color=${cs.color} bg=${cs.background}`,
      ).toBeGreaterThanOrEqual(4.5);
      if (theme === "soft") {
        const results = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze();
        expect(results.violations.filter((v) => v.impact === "serious" || v.impact === "critical")).toEqual([]);
      }
    }
  });
});

test.describe("#549 A10 Integrations 品牌名对比（4 主题 ≥3:1 大字口径；TikTok ≥4.5:1）", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  // 卡片名锚点 = web/src/pages/Integrations.tsx CARDS[].name 的当前渲染值：
  // google-ads 已改名 “Google Ads / GA4”（原 “Google Ads” 是 #549 A10 时的存量文案）。
  const CARDS = [
    { slug: "google-ads", name: "Google Ads / GA4" },
    { slug: "tiktok", name: "TikTok" },
    { slug: "facebook-cost", name: "Facebook" },
    { slug: "cloudflare", name: "Cloudflare" },
    { slug: "namecheap", name: "Namecheap" },
  ];

  for (const theme of ["light", "soft", "dark", "dark-hc"] as const) {
    test(`${theme}: 全部卡片名可视、对比达标，TikTok 无暗色黑字回退`, async ({ page }) => {
      await stubApp(page);
      await page.addInitScript((t) => localStorage.setItem("tc-theme", t), theme);
      await page.goto("/integrations");
      await expect(page.getByRole("heading", { name: "集成", exact: true })).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      for (const cardDef of CARDS) {
        // 平台名 span 为 text-2xl font-semibold（≈24px 粗体 = WCAG 大字口径 ≥3:1）。
        const card = page.getByTestId(`integration-${cardDef.slug}`);
        const row = await card.evaluate((el, expected) => {
          const cs = getComputedStyle(el);
          const nameEl = [...el.querySelectorAll("span")].find((span) => (span.textContent ?? "").trim() === expected);
          if (!nameEl) return null;
          const tcs = getComputedStyle(nameEl);
          return {
            text: nameEl.textContent,
            color: tcs.color,
            background: cs.backgroundColor,
          };
        }, cardDef.name);
        expect(row, `${theme} ${cardDef.name} card missing name span`).not.toBeNull();
        expect(
          contrastOf(row!.color, row!.background),
          `${theme} ${cardDef.name} color=${row!.color} bg=${row!.background}`,
        ).toBeGreaterThanOrEqual(3);
      }
      // TikTok 专用断言：深色档必须使用反白文字（不是 #111111 黑字回退），且 ≥4.5:1。
      const tiktok = page.getByTestId("integration-tiktok");
      const tiktokColors = await tiktok.evaluate((el) => {
        const cs = getComputedStyle(el);
        const nameEl = [...el.querySelectorAll("span")].find((s) => (s.textContent ?? "").trim() === "TikTok")!;
        const tcs = getComputedStyle(nameEl);
        return { color: tcs.color, background: cs.backgroundColor };
      });
      expect(contrastOf(tiktokColors.color, tiktokColors.background), `${theme} TikTok name`).toBeGreaterThanOrEqual(
        4.5,
      );
    });
  }
});

test.describe("#549 Appearance 5 主题档冒烟（不回归）", () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  const THEME_DATA: Record<string, string> = {
    浅色: "light",
    柔和浅色: "soft",
    深色: "dark",
    高对比深色: "dark-hc",
  };

  test("5 档位切换并写出 data-theme（含 auto 解析 light/dark）", async ({ page }) => {
    await stubApp(page);
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => localStorage.setItem("admin.token", "test"));
    await page.goto("/settings/appearance");
    await expect(page.getByTestId("settings-appearance")).toBeVisible();
    for (const [name, expected] of Object.entries(THEME_DATA)) {
      await page.getByRole("radio", { name, exact: true }).check();
      await expect(page.locator("html")).toHaveAttribute("data-theme", expected);
    }
    await page.getByRole("radio", { name: "跟随系统", exact: true }).check();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.getByRole("radio", { name: "跟随系统", exact: true })).toBeChecked();
  });
});
