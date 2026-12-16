import type { Page } from "@playwright/test";

import {
  mockArchiveApi,
  mockBrandingApi,
  mockCampaignClickApiMetadata,
  mockNotificationsApi,
  mockOfferCapacityApi,
  mockSettingsApi,
} from "../helpers";

// M6.5 PA-3/PA-7：视觉与六态基线只使用固定 fixture。
// 所有接口返回固定值，页面不得依赖真实 D1/AE，也不得出现时间/随机数文本。

export const FIXED_NOW = "2026-11-04T12:00:00.000Z";

const CAMPAIGNS = [
  {
    id: "camp-demo-1",
    name: "Demo Campaign One",
    state: "active",
    default_offer_id: "offer-demo-1",
    default_source_id: "source-demo-1",
    blacklist: "",
    whitelist: "",
    list_mode: "blacklist",
    block_redirect: "",
    notes: "",
    created_at: FIXED_NOW,
    updated_at: FIXED_NOW,
  },
  {
    id: "camp-demo-2",
    name: "Demo Campaign Two",
    state: "inactive",
    default_offer_id: "",
    default_source_id: "",
    blacklist: "",
    whitelist: "",
    list_mode: "blacklist",
    block_redirect: "",
    notes: "",
    created_at: FIXED_NOW,
    updated_at: FIXED_NOW,
  },
];

const OFFERS = [
  {
    id: "offer-demo-1",
    name: "Demo Offer One",
    url: "https://example.com/one",
    currency: "USD",
    payout: 12.5,
    status: "active",
    notes: "",
    created_at: FIXED_NOW,
    updated_at: FIXED_NOW,
  },
  {
    id: "offer-demo-2",
    name: "Demo Offer Two",
    url: "https://example.com/two",
    currency: "USD",
    payout: 30,
    status: "paused",
    notes: "",
    created_at: FIXED_NOW,
    updated_at: FIXED_NOW,
  },
];

const ENTITY_ROWS: Record<string, unknown[]> = {
  campaigns: CAMPAIGNS,
  offers: OFFERS,
  flows: [
    {
      id: "flow-demo-1",
      name: "Flow One",
      campaign_id: "camp-demo-1",
      offer_id: "offer-demo-1",
      landing_id: "",
      is_default: 1,
      state: "active",
      weight: 100,
      position: 0,
      filters: "",
      created_at: FIXED_NOW,
      updated_at: FIXED_NOW,
    },
  ],
  landings: [
    {
      id: "landing-demo-1",
      name: "Landing One",
      type: "html",
      campaign_id: "camp-demo-1",
      html: "",
      created_at: FIXED_NOW,
      updated_at: FIXED_NOW,
    },
  ],
  sources: [
    {
      id: "source-demo-1",
      name: "Source One",
      type: "direct",
      api_config: "",
      created_at: FIXED_NOW,
      updated_at: FIXED_NOW,
    },
  ],
  networks: [
    {
      id: "network-demo-1",
      name: "Network One",
      status: "active",
      notes: "",
      created_at: FIXED_NOW,
      updated_at: FIXED_NOW,
    },
  ],
  domains: [
    {
      id: "domain-demo-1",
      hostname: "track.example.com",
      campaign_id: "camp-demo-1",
      is_primary: 1,
      created_at: FIXED_NOW,
      updated_at: FIXED_NOW,
    },
  ],
  // #22：Groups 下拉/列表的数据源。
  groups: [
    {
      id: "group-demo-1",
      name: "Group One",
      notes: "",
      created_at: FIXED_NOW,
      updated_at: FIXED_NOW,
    },
  ],
};

// 编辑器详情：id 与 shell.spec 的深链一致（demo / o-demo / f-demo …）。
const ENTITY_DETAILS: Record<string, Record<string, unknown>> = {
  "campaigns/demo": CAMPAIGNS[0],
  "offers/o-demo": OFFERS[0],
  "flows/f-demo": ENTITY_ROWS.flows[0] as Record<string, unknown>,
  "landings/l-demo": ENTITY_ROWS.landings[0] as Record<string, unknown>,
  "sources/s-demo": ENTITY_ROWS.sources[0] as Record<string, unknown>,
  "networks/n-demo": ENTITY_ROWS.networks[0] as Record<string, unknown>,
  "domains/d-demo": ENTITY_ROWS.domains[0] as Record<string, unknown>,
};

const SUMMARY = {
  ok: true,
  clicks: 1200,
  uniques: 980,
  conversions: 24,
  rejected: 2,
  cost: 120,
  revenue: 360,
  payout: 360,
  profit: 240,
  roi: 200,
  conversionRate: 2.45,
};

const DIM_ROWS = [
  {
    name: "camp-demo-1",
    clicks: 900,
    uniques: 740,
    conversions: 18,
    cost: 90,
    revenue: 270,
    profit: 180,
    cr: 2.43,
    roi: 200,
    epc: 0.3,
  },
  {
    name: "camp-demo-2",
    clicks: 300,
    uniques: 240,
    conversions: 6,
    cost: 30,
    revenue: 90,
    profit: 60,
    cr: 2.5,
    roi: 200,
    epc: 0.3,
  },
];

// 维表值必须与实体 id 同域：否则 Dashboard 的 Offer/Landing/Source 面板会显示
// campaign id，对象列表按 row.id 关联指标也全部落空（指标恒为 0），基线变假阳性。
const DIM_NAMES: Record<string, string[]> = {
  campaignId: ["camp-demo-1", "camp-demo-2"],
  offerId: ["offer-demo-1", "offer-demo-2"],
  landingId: ["landing-demo-1", "landing-demo-2"],
  sourceId: ["source-demo-1", "source-demo-2"],
  flowId: ["flow-demo-1", "flow-demo-2"],
  subId: ["sub-demo-1", "sub-demo-2"],
  country: ["US", "DE"],
  device: ["desktop", "mobile"],
  os: ["Windows", "iOS"],
  browser: ["Chrome", "Safari"],
};

// 实体列表实际请求带 `?limit=200&offset=0`，正则必须容忍 query，否则漏桩的请求
// 会打到真实 Worker 返回 401，apiFetch 清 token 跳登录页，截图静默变成登录页。
const ENTITY_RE = /\/api\/admin\/(offers|campaigns|flows|landings|sources|networks|domains|groups)(\?.*)?$/;
const ENTITY_DETAIL_RE =
  /\/api\/admin\/(offers|campaigns|flows|landings|sources|networks|domains|groups)\/([^/?]+)(\?.*)?$/;

export interface ParityMockState {
  /** 命中兜底 500 的路径；视觉用例必须断言为空。 */
  unmocked: string[];
}

/** 固定 API 桩：auth/health/stats/report/entities/settings/branding/archive。 */
export async function mockParityApi(page: Page): Promise<ParityMockState> {
  const state: ParityMockState = { unmocked: [] };
  // Migrated lists default to Mantine; parity snapshots keep the legacy fallback for migrated entity lists.
  await page.addInitScript(() => {
    for (const name of ["offers", "landings", "sources", "networks", "groups", "domains"])
      localStorage.setItem(`${name}.ui`, "legacy");
  });

  // 兜底（最先注册 = 优先级最低）：漏桩的 admin 接口直接 500，让页面进错误态，
  // 而不是静默 401 跳登录页把基线截成登录页。命中路径交给用例断言。
  await page.route("**/api/admin/**", (r) => {
    const path = new URL(r.request().url()).pathname;
    state.unmocked.push(path);
    return r.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, status: 500, error: `unmocked admin API: ${path}` }),
    });
  });
  await page.route("**/api/admin/bootstrap**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        me: { ok: true, sub: "admin", role: "administrator" },
        currency: "USD",
        timezone: "Asia/Shanghai",
        customMetrics: [],
      }),
    }),
  );
  // #614 起列表/编辑器按 /auth/me 的 role/permissions 决定读写入口（use-me.ts canRead/canWrite）。
  // 与真实 Worker 响应（src/routes/auth.ts:108-117）对齐：缺 role 会被当作无写权 member，
  // 新建/编辑/删除入口全部隐藏，快照与用户任务会退化成只读态。
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        sub: "admin",
        role: "administrator",
        permissions: {},
        iat: 1,
        exp: 9999999999,
      }),
    }),
  );
  await page.route("**/api/health", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, status: "ok", environment: "test", db: "ok", version: "test" }),
    }),
  );
  await page.route("**/api/stats/summary**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(SUMMARY) }),
  );
  await page.route("**/api/runtime/custom-metrics**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, items: [] }) }),
  );
  await page.route("**/api/report/saved**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, reports: [] }) }),
  );
  // 单一路由按 query 分派：bucket → 时间序列；dim → 维表（键名必须等于 dim）；
  // 其余 → 通用行。避免多条同前缀路由的匹配顺序歧义。
  await page.route(/\/api\/report\/over\?/, (r) => {
    const q = new URL(r.request().url()).searchParams;
    const dim = q.get("dim");
    const names = dim ? DIM_NAMES[dim] : undefined;
    const rows = q.get("bucket")
      ? [{ bucket: "2026-11-04T00:00:00.000Z", ...DIM_ROWS[0] }]
      : dim
        ? DIM_ROWS.map((row, i) => ({ ...row, [dim]: names?.[i] ?? row.name }))
        : DIM_ROWS;
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows }) });
  });
  await page.route(/\/api\/dashboard\/bootstrap\?/, (r) => {
    const q = new URL(r.request().url()).searchParams;
    const since = q.get("since_iso") ?? "2026-11-04T00:00:00.000Z";
    const dims = (q.get("dims") ?? "")
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean);
    const panels = Object.fromEntries(
      dims.map((dim) => {
        const names = DIM_NAMES[dim];
        const rows = DIM_ROWS.map((row, i) => ({ ...row, [dim]: names?.[i] ?? row.name }));
        return [dim, { ok: true, data: { ok: true, dim, since, rows } }];
      }),
    );
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        since,
        bucket: q.get("bucket") ?? "hour",
        summary: { ok: true, data: SUMMARY },
        series: { ok: true, data: { ok: true, since, rows: [{ bucket: "2026-11-04T00:00:00.000Z", ...DIM_ROWS[0] }] } },
        panels,
        recent: { ok: true, data: { ok: true, since, limit: 10, rows: [], has_more: false, next_before: null } },
      }),
    });
  });
  await page.route(/\/api\/report\/networks\?/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        rows: [
          {
            name: "network-demo-1",
            clicks: 900,
            uniques: 740,
            conversions: 18,
            cost: 90,
            revenue: 270,
            profit: 180,
            cr: 2.43,
            roi: 200,
            epc: 0.3,
          },
        ],
      }),
    }),
  );
  await page.route(/\/api\/report\/group\?/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        dims: ["campaignId"],
        rows: DIM_ROWS.map((row) => ({ ...row, values: [row.name] })),
      }),
    }),
  );
  await page.route(/\/api\/report\?campaign=/, (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        rows: [{ bucket: "2026-11-04T00:00:00.000Z", clicks: 1200, uniques: 980, conversions: 24 }],
      }),
    }),
  );
  // /users 视觉基线此前因缺桩落进错误态（unmocked admin API: /api/admin/users）。
  await page.route("**/api/admin/users**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        users: [{ id: "1", username: "admin", role: "administrator", permissions: {}, archived_at: null }],
        environmentAdmin: null,
      }),
    }),
  );
  await page.route("**/api/admin/clicks**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [], next_before: null }),
    }),
  );
  await page.route("**/api/admin/conversions**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [], next_before: null, next_before_id: null }),
    }),
  );
  // rollup/status 由 mockSettingsApi 统一提供（后注册优先）；此处不再重复注册，
  // 避免两套数据不一致导致「改了桩却不生效」。
  // #34：/reports/exported 首屏拉导出历史。
  await page.route("**/api/admin/exports**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, limit: 100, rows: [] }),
    }),
  );
  await page.route("**/api/admin/landings/*/zip", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, zip: null }) }),
  );
  // #106-S1：Flow 编辑页会预拉 Monitoring 任务；视觉基线保持空任务，不引入时间态。
  await page.route("**/api/admin/flows/*/monitoring-tasks", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, tasks: [] }) }),
  );
  await mockOfferCapacityApi(page);
  await page.route(ENTITY_DETAIL_RE, (r) => {
    const parts = new URL(r.request().url()).pathname.split("/");
    const key = `${parts[parts.length - 2]}/${decodeURIComponent(parts[parts.length - 1])}`;
    const entity = parts[parts.length - 2];
    const id = decodeURIComponent(parts[parts.length - 1]);
    const row =
      ENTITY_DETAILS[key] ?? ENTITY_ROWS[entity]?.find((entry) => (entry as Record<string, unknown>).id === id);
    if (!row) {
      return r.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ ok: false, status: 404, error: "not found" }),
      });
    }
    return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, row }) });
  });
  await page.route(ENTITY_RE, (r) => {
    // #24：列表走服务端分页/过滤/排序，桩必须按 query 切片并返回 total。
    const url = new URL(r.request().url());
    const name = url.pathname.split("/").pop() as string;
    const all = ENTITY_ROWS[name] ?? [];
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") ?? 100)));
    const offset = Math.max(0, Number(url.searchParams.get("offset") ?? 0));
    const text = (url.searchParams.get("q") ?? "").trim().toLowerCase();
    const state = url.searchParams.get("state") ?? "";
    const group = url.searchParams.get("group") ?? "";
    const source = url.searchParams.get("source") ?? "";
    const network = url.searchParams.get("network") ?? "";
    const sort = url.searchParams.get("sort") ?? "created_at";
    const dir = url.searchParams.get("order") === "asc" ? 1 : -1;
    const searchKey = name === "domains" ? "hostname" : "name";
    const value = (row: unknown, key: string) => String((row as Record<string, unknown>)[key] ?? "");
    const rows = all
      .filter((row) => (text ? value(row, searchKey).toLowerCase().includes(text) : true))
      .filter((row) => (state ? (value(row, "state") || value(row, "status")) === state : true))
      .filter((row) => (group ? value(row, "group_name") === group : true))
      .filter((row) => (source ? value(row, "default_source_id") === source : true))
      .filter((row) => (network ? value(row, "network_id") === network : true))
      .slice()
      .sort((a, b) => (value(a, sort) === value(b, sort) ? 0 : (value(a, sort) < value(b, sort) ? -1 : 1) * dir));
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, limit, offset, total: rows.length, rows: rows.slice(offset, offset + limit) }),
    });
  });
  await mockSettingsApi(page);
  await mockCampaignClickApiMetadata(page);
  await mockBrandingApi(page);
  await mockArchiveApi(page);
  await mockNotificationsApi(page);
  return state;
}

/** 导航前：固定视口 + 减弱动画。 */
export async function stabilize(page: Page, width = 1280, height = 720): Promise<void> {
  await page.setViewportSize({ width, height });
  await page.emulateMedia({ reducedMotion: "reduce" });
}

/** 导航后：必须重新注入，`addStyleTag` 不会跨 document 存活。 */
export async function hideMotion(page: Page): Promise<void> {
  await page.addStyleTag({
    content: `
      *, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }
      html { scrollbar-width: none; }
    `,
  });
}

export interface ParityPage {
  path: string;
  slug: string;
  heading: string;
  testId?: string;
  /** 截图前的结构性断言：证明快照里的数据确实按该页面语义渲染（不是同一份桩串场）。 */
  checks?: Array<[testId: string, text: string]>;
  /** 默认只在 1280×720 跑；核心页额外跑 1440×900。 */
  widths?: number[];
}

// M6.5 PA-3：覆盖当前全部 P0 路由（列表/编辑/报表/设置/维护）。
// heading/testId 用于证明截图确实是目标页，而不是被 401 跳走的登录页。
export const PARITY_PAGES: ParityPage[] = [
  {
    path: "/",
    slug: "dashboard",
    heading: "Dashboard",
    checks: [
      ["panel-campaignId", "camp-demo-1"],
      ["panel-landingId", "landing-demo-1"],
      ["panel-offerId", "offer-demo-1"],
      ["panel-sourceId", "source-demo-1"],
    ],
  },
  { path: "/trends", slug: "trends", heading: "Trends" },
  { path: "/reports/create", slug: "reports-create", heading: "Report" },
  { path: "/reports/clicks", slug: "reports-clicks", heading: "Clicks log" },
  { path: "/reports/conversions", slug: "reports-conversions", heading: "Conversions log" },
  { path: "/reports/exported", slug: "reports-exported", heading: "Exported reports" },
  {
    path: "/campaigns",
    slug: "campaigns",
    heading: "Campaigns",
    testId: "object-list-campaigns",
    widths: [1280, 1440],
    checks: [["campaigns-table", "900"]],
  },
  { path: "/campaigns/demo", slug: "campaign-editor", heading: "Campaign 编辑器", testId: "campaign-editor" },
  { path: "/flows", slug: "flows", heading: "Flows", testId: "object-list-flows" },
  { path: "/flows/f-demo", slug: "flow-editor", heading: "Flow 编辑器", testId: "fullpage-entity-editor" },
  {
    path: "/offers",
    slug: "offers",
    heading: "Offers",
    testId: "object-list-offers",
    widths: [1280, 1440],
    checks: [["entity-table", "900"]],
  },
  { path: "/offers/o-demo", slug: "offer-editor", heading: "Offer 编辑器", testId: "fullpage-entity-editor" },
  {
    path: "/landings",
    slug: "landings",
    heading: "Landings",
    testId: "object-list-landings",
    checks: [["entity-table", "900"]],
  },
  { path: "/landings/l-demo", slug: "landing-editor", heading: "Landing 编辑器", testId: "landing-page-editor" },
  {
    path: "/sources",
    slug: "sources",
    heading: "Sources",
    testId: "object-list-sources",
    checks: [["entity-table", "900"]],
  },
  { path: "/sources/s-demo", slug: "source-editor", heading: "Source 编辑器", testId: "object-editor" },
  { path: "/networks", slug: "networks", heading: "Networks", testId: "object-list-networks" },
  { path: "/networks/n-demo", slug: "network-editor", heading: "Network 编辑器", testId: "object-editor" },
  { path: "/domains", slug: "domains", heading: "Domains", testId: "object-list-domains" },
  { path: "/domains/d-demo", slug: "domain-editor", heading: "Domain 编辑器", testId: "object-editor" },
  { path: "/users", slug: "users", heading: "Users", testId: "users-page" },
  { path: "/integrations", slug: "integrations", heading: "集成" },
  { path: "/integrations/google-ads", slug: "integration-detail", heading: "How to integrate with Google Ads?" },
  { path: "/settings/main", slug: "settings-main", heading: "Main settings", widths: [1280, 1440] },
  { path: "/settings/bots", slug: "settings-bots", heading: "Bot lists" },
  { path: "/settings/system", slug: "settings-system", heading: "System settings" },
  { path: "/settings/privacy", slug: "settings-privacy", heading: "Privacy" },
  { path: "/settings/branding", slug: "settings-branding", heading: "Branding" },
  { path: "/settings/custom-metrics", slug: "settings-custom-metrics", heading: "Custom metrics" },
  { path: "/settings/conversion-types", slug: "settings-conversion-types", heading: "Conversion types" },
  { path: "/settings/geo-dbs", slug: "settings-geo-dbs", heading: "Geo DBs" },
  { path: "/maintenance/geo-profiles", slug: "maintenance-geo-profiles", heading: "Geo profiles" },
  { path: "/maintenance/logs", slug: "maintenance-logs", heading: "Logs" },
  { path: "/maintenance/import", slug: "maintenance-import", heading: "Import conversions" },
  { path: "/maintenance/archive", slug: "maintenance-archive", heading: "Archive", widths: [1280, 1440] },
  { path: "/login", slug: "login", heading: "管理员登录", widths: [1280, 1440] },
];
