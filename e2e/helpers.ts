import type { Locator, Page } from "@playwright/test";

/** 固定页面语言（i18next 检测顺序 localStorage → navigator；e2e 默认 locale=zh-CN）。
 * 报表/创建/导出页双语后，依赖英文锚点的规格须先调用本函数（与 campaigns-page 等既有规格同模式）。 */
export async function seedLocale(page: Page, lng = "en-US"): Promise<void> {
  await page.addInitScript((value) => localStorage.setItem("i18nextLng", value), lng);
}

/** 固化「报表时区」（Settings → Main）——preview Worker 会在 HTML 头部内联当前 D1 设置
 *  （`#__TC_BOOTSTRAP__`，本机默认 Asia/Shanghai），display-timezone store 在首帧就消费它，
 *  因此 /api/admin/bootstrap 桩无法决定首屏时区。日期/时间断言必须与报表时区绑定，
 *  否则「Date and time」（跟随时区，#463）与 Year/Month/Day/Hour（按契约切 UTC 事件时间）
 *  会互相矛盾：断言只在报表时区 = UTC 时可读且确定。
 *  用法：goto 之前调用；同时把 /api/admin/bootstrap 桩的 timezone 对齐成同一值。 */
export async function pinReportTimezone(page: Page, timezone: string): Promise<void> {
  await page.route("**/reports/**", async (route) => {
    if (route.request().resourceType() !== "document") return route.fallback();
    const response = await route.fetch();
    const html = await response.text();
    const patchJson = (open: string, json: string, close: string) => {
      try {
        const parsed = JSON.parse(json) as Record<string, unknown>;
        return open + JSON.stringify({ ...parsed, timezone }) + close;
      } catch {
        return open + json + close; // 内联内容异常时保持原样，让断言暴露而非静默改写
      }
    };
    const patched = html
      .replace(
        /(<script type="application\/json" id="__TC_BOOTSTRAP__">)([\s\S]*?)(<\/script>)/,
        (_match, open: string, json: string, close: string) => patchJson(open, json, close),
      )
      // #881 Phase 3 起前端优先读取 window.__DSH_INITIAL__（同为内联时区来源），两处都要同步改写。
      .replace(
        /(window\.__DSH_INITIAL__ = )(\{[\s\S]*?\})(;<\/script>)/,
        (_match, open: string, json: string, close: string) => patchJson(open, json, close),
      );
    await route.fulfill({ response, body: patched });
  });
}

/** #541 通知中心默认空态桩：壳层在大多数页面都会拉一次只读通知列表；
 *  不桩的话 preview 对 /api/admin/notifications 真实 500 → 浏览器 console error，
 *  破坏「无 console error」门禁。专属断言用后注册的 route 覆盖本桩。 */
export async function mockNotificationsApi(page: Page): Promise<void> {
  await page.route("**/api/admin/bootstrap*", (route) =>
    route.fulfill({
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
  await page.route("**/api/admin/notifications*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, generatedAt: "2026-01-01T00:00:00.000Z", limit: 20, items: [] }),
    }),
  );
}

/** 日志页（Click log / Conversion log）兜底空实体列表桩：
 *  LogQuickFilterBar 的 RemoteEntitySelect 会拉取 campaigns / offers 下拉选项；
 *  必须在专有桩之前注册，且绝不放进 mockNotificationsApi，以免覆盖 mockParityApi / mockEntityApi 的真实列表桩。 */
export async function mockEntityFallbackLists(page: Page): Promise<void> {
  await page.route("**/api/admin/campaigns?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [], total: 0, limit: 25, offset: 0 }),
    }),
  );
  await page.route("**/api/admin/offers?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, rows: [], total: 0, limit: 25, offset: 0 }),
    }),
  );
}

/** Mock Dashboard shell (stats, recent clicks/conversions, auth/me, health). */
export async function mockDashboardApi(page: Page): Promise<void> {
  await mockNotificationsApi(page);
  await page.route("**/api/admin/bootstrap**", (r) =>
    r.fulfill({
      json: {
        ok: true,
        me: { ok: true, sub: "admin", role: "administrator" },
        currency: "USD",
        timezone: "Asia/Shanghai",
        customMetrics: [],
      },
    }),
  );
  await page.route("**/api/dashboard/bootstrap**", (r) => {
    const url = new URL(r.request().url());
    const since = url.searchParams.get("since_iso") ?? "2026-11-01T00:00:00Z";
    const dims = (url.searchParams.get("dims") ?? "")
      .split(",")
      .map((d) => d.trim())
      .filter(Boolean);
    const panels = Object.fromEntries(dims.map((dim) => [dim, { ok: true, data: { ok: true, dim, since, rows: [] } }]));
    const summaryData = {
      ok: true,
      since,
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
    };
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        since,
        bucket: url.searchParams.get("bucket") ?? "hour",
        ...(url.searchParams.get("include_summary") === "0" ? {} : { summary: { ok: true, data: summaryData } }),
        series: { ok: true, data: { ok: true, since, rows: [] } },
        panels,
        ...(url.searchParams.get("include_recent") === "0"
          ? {}
          : { recent: { ok: true, data: { ok: true, since, limit: 10, rows: [], next_before: null } } }),
        ...(url.searchParams.get("include_campaigns") === "1"
          ? { campaigns: { ok: true, data: { rows: [], truncated: false } } }
          : {}),
      }),
    });
  });
  await page.route("**/api/runtime/custom-metrics**", (r) => r.fulfill({ json: { ok: true, items: [] } }));
  await page.route("**/api/report/over**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) }),
  );
  await page.route("**/api/report/saved**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, reports: [] }) }),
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
  await page.route("**/api/health", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, status: "ok", environment: "test", db: "ok", version: "test" }),
    }),
  );
  await page.route("**/api/admin/flows/*/monitoring-tasks", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, tasks: [] }) }),
  );
  await page.route("**/api/admin/landings/*/zip", (r) => r.fulfill({ json: { ok: true, zip: null } }));
}

/** Select a server-searched relation by its visible object name. */
export async function pickRelation(scope: Page | Locator, label: string, name: string) {
  const input = scope.getByRole("combobox", { name: label, exact: true });
  await input.click();
  await input.fill(name);
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const listboxRoot = "page" in scope ? scope.page() : scope;
  await listboxRoot
    .getByRole("listbox", { name: `${label} options`, exact: true })
    .getByRole("option", { name: new RegExp(`^${escaped}(?:\\s+#|$)`) })
    .click();
}

// E2E 公共桩：管理侧实体 API（列表/详情）与本地会话 token。
// 各路由矩阵只需要「页面能渲染且控制台无错」，不做业务断言（CRUD 断言见 crud.spec.ts）。

const ENTITY_RE = /\/api\/admin\/(offers|campaigns|flows|landings|sources|networks|domains|groups)(\?[^/]*)?$/;
const ENTITY_ITEM_RE = /\/api\/admin\/(offers|campaigns|flows|landings|sources|networks|domains|groups)\/([^/?]+)$/;

/** Existing Campaign fixtures have no Click API credential; writes require a dedicated fixture. */
export async function mockCampaignClickApiMetadata(page: Page): Promise<void> {
  await page.route("**/api/admin/campaigns/*/click-api-token", (route) =>
    route.request().method() === "GET"
      ? route.fulfill({ json: { ok: true, enabled: false, has_token: false, issued_at: null } })
      : route.fallback(),
  );
  // Campaign header tracking link: unmocked it reaches the real preview, returns 401 and redirects to /login.
  // Specs that assert a specific link payload register their own route afterwards (later routes win).
  await page.route("**/api/admin/tracking-links", (route) =>
    route.fulfill({
      json: {
        ok: true,
        url: "https://t.demo.example/c/1",
        token: null,
        campaignId: "1",
        offerId: "",
        issuedAt: new Date().toISOString(),
      },
    }),
  );
}

/** Offer 全页编辑器 Main tab 读取实时容量状态；缺桩会打真实 Worker 401 清 token 跳登录。
 *  Specs that assert live capacity register their own route afterwards (later routes win). */
export async function mockOfferCapacityApi(page: Page): Promise<void> {
  await page.route("**/api/admin/offers/*/capacity", (route) => {
    const id = new URL(route.request().url()).pathname.split("/")[4] ?? "";
    return route.fulfill({
      json: {
        ok: true,
        capacity: {
          offerId: id,
          enabled: false,
          exhausted: false,
          timezone: "UTC",
          day: { localDate: "", since: "", until: "", used: 0, limit: null, remaining: null },
          total: { used: 0, limit: null, remaining: null },
        },
      },
    });
  });
}

export async function mockEntityApi(page: Page): Promise<void> {
  await mockNotificationsApi(page);
  await page.route("**/api/admin/auth/me**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, sub: "admin", role: "administrator", iat: 1, exp: 9999999999 }),
    }),
  );
  await mockCampaignClickApiMetadata(page);
  await mockOfferCapacityApi(page);
  await page.route("**/api/report/networks**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) }),
  );
  await page.route("**/api/report/saved**", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, reports: [] }) }),
  );
  await page.route(ENTITY_ITEM_RE, async (route) => {
    const url = new URL(route.request().url());
    const parts = url.pathname.split("/");
    const id = decodeURIComponent(parts[parts.length - 1]);
    const method = route.request().method();
    if (method === "DELETE") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, archived: true }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        row: { id, name: "demo", hostname: "demo.example.com", created_at: "", updated_at: "" },
      }),
    });
  });
  await page.route(ENTITY_RE, async (route) => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, rows: [] }) });
  });
}

export const E2E_TOKEN = "e2e-token";

/** F7 #7：Archive 空态桩；shell/capture 路由矩阵只需页面能渲染。 */
export async function mockArchiveApi(page: Page): Promise<void> {
  const counts = { offers: 0, campaigns: 0, flows: 0, landings: 0, sources: 0, networks: 0, domains: 0 };
  await page.route("**/api/admin/archive**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, entity: "campaigns", retentionDays: 60, purged: 0, counts, rows: [] }),
    }),
  );
}

/** F7 #6：品牌资产空态桩。壳层/登录页会拉公开元数据，Branding 页还会拉 admin 元数据；
 *  不桩的话 e2e-token 不是合法 JWT，401 会触发 apiFetch 清 token 并跳登录。 */
export async function mockBrandingApi(page: Page): Promise<void> {
  await mockNotificationsApi(page);
  await page.route("**/api/admin/branding**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        assets: { logo: null, favicon: null },
        limits: {
          maxBytes: 524288,
          types: { logo: ["image/png", "image/svg+xml"], favicon: ["image/png", "image/svg+xml", "image/x-icon"] },
          urls: { logo: "/api/branding/logo", favicon: "/api/branding/favicon" },
        },
      }),
    }),
  );
  await page.route("**/api/branding**", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, logo: null, favicon: null }),
    }),
  );
}

/** M6.4 设置 API 桩：GET 返回完整 bundle，PUT 更新内存并记录。 */
export interface SettingsMockState {
  saves: Array<{ key: string; value: unknown }>;
  data: any;
}

export async function mockSettingsApi(page: Page, overrides: Record<string, unknown> = {}): Promise<SettingsMockState> {
  await mockNotificationsApi(page);
  // Existing editor fixtures need a default for the separately paginated history endpoint.
  await page.route("**/api/admin/flows/*/monitoring-events?**", (route) =>
    route.fulfill({ json: { ok: true, total: 0, limit: 20, offset: 0, events: [] } }),
  );
  const state: SettingsMockState = {
    saves: [],
    data: {
      ok: true,
      keys: [
        "main",
        "bots",
        "system",
        "privacy",
        "postback",
        "custom_metrics",
        "conversion_types",
        "geo_profiles",
        "templates",
        "ip_dbs",
      ],
      settings: {
        main: {
          landingPath: "lander",
          currency: "USD",
          reportTimezone: "Asia/Shanghai",
          s2sTimeoutSeconds: 5,
          autosave: false,
          adminByIp: true,
          trackingCookies: true,
          phpLandings: true,
          ignorePrefetch: true,
          aliases: { keyword: "keyword, utm_term, utm_kwd", source: "source, utm_source" },
        },
        bots: {
          enableUserAgentList: true,
          enableIpList: true,
          emptyUaAsBot: false,
          skipBotCost: false,
          enableDatacenterAsnList: false,
          customAsnList: "",
          enableTrustedBotList: false,
          trustedAsnList: "",
          trustedIpList: "",
          extraIpList: "",
          extraSignatures: "",
        },
        system: {
          auditLogRetentionDays: 7,
          lpTokenMinutes: 1440,
          archiveRetentionDays: 60,
          reportDisplay: "tree",
          reportConversionDate: "click",
          statsEnabled: true,
          statsRetentionDays: 256,
        },
        privacy: { allowCollectingData: true },
        postback: {
          aliases: {
            subid: ["subid", "trackID"],
            status: ["type"],
            payout: ["revenue", "payout"],
            tid: ["transaction_id"],
            date: ["date", "created_at"],
          },
        },
        custom_metrics: { items: [] },
        conversion_types: {
          items: [
            {
              id: "sale",
              name: "Sale",
              values: ["sale", "approved"],
              includeInConversions: true,
              includeInRevenue: true,
              sendPostback: false,
              nextStatuses: [],
            },
          ],
        },
        geo_profiles: {
          items: [{ id: "usa-canada", name: "USA and Canada", countries: ["United States", "Canada"] }],
        },
        templates: {
          sources: [
            {
              id: "rollerads",
              name: "RollerAds",
              transMode: "redirect",
              tokenString: "cost={cost}&src_clid=${SUBID}&utm_campaign=pr{campaignid}",
              slots: [
                { key: "cost", parameter: "cost", placeholder: "{cost}", label: "Cost", role: null, enabled: true },
                {
                  key: "src_clid",
                  parameter: "src_clid",
                  placeholder: "${SUBID}",
                  label: "Click ID",
                  role: null,
                  enabled: true,
                },
                {
                  key: "t1",
                  parameter: "campaignid",
                  placeholder: "{campaignId}",
                  label: "Campaign ID",
                  role: null,
                  enabled: true,
                },
              ],
              basedOn: ["RollerAds"],
            },
          ],
          networks: [
            {
              id: "mobipium",
              name: "MOBIPIUM",
              preferMethod: "s2s",
              autoClickId: { enable: true, suffix: "trk={mc_click_id}", clidParam: "trk" },
              postbackHolder: {
                clid: "{tid}",
                payout: "{pay}",
                currency: null,
                txid: null,
                event: null,
                status: null,
                uri: null,
              },
              basedOn: ["MOBIPIUM"],
            },
          ],
        },
        ip_dbs: { autoUpdate: false, updateHourUtc: 3, updateMinuteUtc: 37 },
      },
      postback: { path: "/api/postback", key: "e2e-postback-key", method: "POST" },
    },
  };

  for (const [key, value] of Object.entries(overrides)) {
    if (key === "main" && value && typeof value === "object" && !Array.isArray(value)) {
      state.data.settings.main = { ...state.data.settings.main, ...value };
    } else {
      state.data.settings[key] = value;
    }
  }

  const API_TO_SETTINGS: Record<string, string> = {
    main: "main",
    bots: "bots",
    system: "system",
    privacy: "privacy",
    postback: "postback",
    custom_metrics: "custom_metrics",
    conversion_types: "conversion_types",
    geo_profiles: "geo_profiles",
    templates: "templates",
    ip_dbs: "ip_dbs",
  };

  await page.route("**/api/runtime/geo-profiles", (route) =>
    route.fulfill({
      json: { ok: true, items: state.data.settings.geo_profiles.items },
    }),
  );

  await page.route("**/api/admin/settings**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === "PUT") {
      const key = decodeURIComponent(url.pathname.split("/").pop() ?? "");
      const value = req.postDataJSON();
      const settingsKey = API_TO_SETTINGS[key];
      if (!settingsKey) {
        await route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ ok: false, error: "unknown key" }),
        });
        return;
      }
      state.saves.push({ key, value });
      state.data.settings[settingsKey] = value;
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ ok: true, key, value }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(state.data) });
  });

  // Geo & IP DBs 目录/状态（Web 页面 useQuery(["ip-dbs"]) 拉取）；缺省只给一条 OK 源，
  // 具体断言在 geo-ip-dbs.spec.ts 用自己的 route（后注册优先）覆盖。
  await page.route("**/api/admin/ip-dbs", async (route) => {
    if (route.request().method() !== "GET") return route.fallback();
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        config: { autoUpdate: false, updateHourUtc: 3, updateMinuteUtc: 37, sources: {} },
        sources: [
          {
            id: "iplogs-datacenter-asns",
            name: "IPLogs datacenter ASNs",
            url: "https://iplogs.com/data/datacenter-asns.csv",
            allowedHosts: ["iplogs.com"],
            kind: "asn",
            license: "CC BY 4.0",
            attribution: "iplogs.com",
            defaultCadence: "daily",
            defaultEnabled: true,
            maxBytes: 1048576,
            countMode: "lines",
            hasHeader: true,
            enabled: true,
            cadence: "daily",
            state: {
              sourceId: "iplogs-datacenter-asns",
              status: "ok",
              lastAttemptAt: "2026-11-25T03:37:00.000Z",
              lastSuccessAt: "2026-11-25T03:37:00.000Z",
              etag: null,
              lastModified: null,
              bytes: 12345,
              records: 456,
              sha256: null,
              httpStatus: 200,
              error: null,
            },
          },
        ],
      }),
    });
  });

  await page.route("**/api/admin/system/status", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        runtime: { environment: "e2e", version: "0.1.0", now: "2026-11-04T00:00:00.000Z", schema: "1.5.0" },
        counters: {
          clicksRolled: 120,
          uniquesRolled: 100,
          conversions: 4,
          approved: 3,
          rejected: 1,
          latestConversionAt: "2026-11-04T00:00:00.000Z",
          rollupRuns: 2,
          rollupOkRuns: 2,
          lastRollupHour: "2026-11-03T23:00:00.000Z",
          lastRollupUpdate: "2026-11-04T00:07:00.000Z",
          lastRollupError: null,
          aeClicks24h: 130,
        },
        entities: { campaigns: 2, offers: 3, flows: 1, landings: 1, sources: 1, networks: 1, domains: 1 },
        components: [
          { name: "Worker runtime", detail: "Cloudflare Workers", status: "OK" },
          { name: "D1", detail: "keitaro-benchmark-db", status: "OK" },
        ],
      }),
    }),
  );

  await page.route("**/api/admin/rollup/status*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        runs: [
          { hour: "2026-11-03T23:00:00.000Z", rows: 20, ok: true, error: null, updatedAt: "2026-11-04T00:07:00.000Z" },
        ],
      }),
    }),
  );

  await page.route("**/api/admin/logs/system*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ ok: true, logs: [], next_before: null }),
    }),
  );

  await page.route("**/api/admin/integrations/capi*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        tokens: { facebook: false, tiktok: false },
        config: {
          facebook: { enabled: false, pixelId: "", eventName: "Purchase" },
          tiktok: { enabled: false, pixelId: "", eventName: "CompletePayment" },
        },
        logs: [],
      }),
    }),
  );

  return state;
}
