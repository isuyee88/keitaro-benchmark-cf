/**
 * adapters-contract.test.ts —— #1193 F2 五个主流流量源成本适配器的 mock 契约测试。
 *
 * 零外网：全部经 SourceFetchContext.fetch 注入；逐平台锁定：
 * 鉴权形态、字段映射（campaign/zone/date/clicks/conversions/spend/currency）、分页、429/5xx 重试与
 * Retry-After、401 单次刷新、静态 token 不重试、空/畸形/错误响应、maxRows、日期窗口分段与"绝不记录/回显凭据"。
 * 验证层级：mock 契约（非真实平台调用；真实凭据验收见 docs/source-cost-adapters.md）。
 */
import { describe, expect, it, vi } from "vitest";
import { createMetaConnector } from "./adapters/meta";
import { createMgidConnector } from "./adapters/mgid";
import { createOutbrainConnector } from "./adapters/outbrain";
import { createTaboolaConnector } from "./adapters/taboola";
import { createTikTokConnector } from "./adapters/tiktok";
import type {
  CostSyncRange,
  SourceCostRecord,
  SourceFetchContext,
  TrafficSourceConnector,
  TrafficSourceConnectorConfig,
  TrafficSourceConnectorKind,
} from "./types";

interface SampleRow {
  campaignId: string;
  campaignName?: string;
  date: string;
  clicks: number;
  spend: number;
  zoneId?: string;
  conversions?: number;
}

interface MockCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

interface MockResponse {
  ok: boolean;
  status: number;
  body: string;
  headers?: Record<string, string>;
}

type Responder = (call: MockCall) => MockResponse;

function makeCtx(
  secrets: Record<string, string>,
  responder: Responder,
  opts: { maxRows?: number } = {},
): { ctx: SourceFetchContext; calls: MockCall[]; sleeps: number[] } {
  const calls: MockCall[] = [];
  const sleeps: number[] = [];
  const ctx: SourceFetchContext = {
    fetch: async (url, init) => {
      const call: MockCall = { url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body };
      calls.push(call);
      const res = responder(call);
      return {
        ok: res.ok,
        status: res.status,
        text: async () => res.body,
        headers: { get: (name: string) => res.headers?.[name.toLowerCase()] ?? null },
      };
    },
    resolveSecret: (ref) => secrets[ref],
    maxRows: opts.maxRows ?? 5_000,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    requestTimeoutMs: 200,
  };
  return { ctx, calls, sleeps };
}

const RANGE: CostSyncRange = { from: "2026-12-06", to: "2026-12-06" };

function sample(over: Partial<SampleRow> = {}): SampleRow {
  return {
    campaignId: "ext-1",
    campaignName: "US Push",
    date: "2026-12-06",
    clicks: 100,
    spend: 12.5,
    zoneId: "zone-1",
    conversions: 3,
    ...over,
  };
}

function rangeRows(count: number, prefix: string): SampleRow[] {
  return Array.from({ length: count }, (_, i) =>
    sample({ campaignId: `${prefix}-${i}`, clicks: 1, spend: 1, conversions: 0 }),
  );
}

interface AuthRetryCase {
  build: (call: MockCall, state: { auths: number; reports: number; refreshes: number }) => MockResponse;
  assert: (calls: MockCall[], rows: SourceCostRecord[]) => void;
}

interface AdapterSpec {
  name: string;
  kind: TrafficSourceConnectorKind;
  connector: TrafficSourceConnector;
  cfg: TrafficSourceConnectorConfig;
  secrets: Record<string, string>;
  authMatch?: RegExp;
  authResponse?: (call: MockCall) => MockResponse;
  reportMatch: RegExp;
  hasZone: boolean;
  hasCampaignName: boolean;
  buildPage: (rows: SampleRow[], meta: { page: number; hasMore: boolean; totalRows: number }) => string;
  assertReportAuth: (call: MockCall) => void;
  assertAuthCall?: (call: MockCall) => void;
  malformedError?: RegExp;
  errorBody?: string;
  errorError?: RegExp;
  pagination: {
    pages: SampleRow[][];
    expectedRows: number;
    assertNext: (reportCalls: MockCall[]) => void;
  };
  authRetry: AuthRetryCase;
  chunk?: { range: CostSyncRange; expectedCalls: number; windows: Array<[string, string]> };
}

const json = (value: unknown): string => JSON.stringify(value);

const ADAPTERS: AdapterSpec[] = [
  {
    name: "Taboola Backstage",
    kind: "taboola",
    connector: createTaboolaConnector(),
    cfg: {
      kind: "taboola",
      accountId: "acct-1",
      authMode: "client_credentials",
      usernameRef: "TABOOLA_CLIENT_ID",
      passwordRef: "TABOOLA_CLIENT_SECRET",
    },
    secrets: { TABOOLA_CLIENT_ID: "cid-secret", TABOOLA_CLIENT_SECRET: "csec-secret" },
    authMatch: /\/backstage\/oauth\/token$/,
    authResponse: () => ({
      ok: true,
      status: 200,
      body: json({ access_token: "tok-taboola", token_type: "bearer", expires_in: 43200 }),
    }),
    reportMatch: /\/reports\/campaign-summary\/dimensions\/campaign_day_breakdown/,
    hasZone: false,
    hasCampaignName: true,
    buildPage: (rows, meta) =>
      json({
        results: rows.map((r) => ({
          date: r.date,
          campaign: r.campaignId,
          campaign_name: r.campaignName,
          clicks: r.clicks,
          impressions: r.clicks * 10,
          spent: r.spend,
          conversions: r.conversions,
          currency: "USD",
        })),
        recordCount: meta.totalRows,
      }),
    assertAuthCall: (call) => {
      expect(call.method).toBe("POST");
      expect(call.headers["content-type"]).toContain("application/x-www-form-urlencoded");
      expect(call.body).toContain("client_id=cid-secret");
      expect(call.body).toContain("client_secret=csec-secret");
      expect(call.body).toContain("grant_type=client_credentials");
    },
    assertReportAuth: (call) => {
      expect(call.headers.authorization).toBe("Bearer tok-taboola");
      expect(call.url).toContain(
        "/backstage/api/1.0/acct-1/reports/campaign-summary/dimensions/campaign_day_breakdown",
      );
      expect(decodeURIComponent(call.url)).toContain("start_date=2026-12-06");
    },
    pagination: {
      pages: [[sample({ campaignId: "ext-1" }), sample({ campaignId: "ext-2" })], [sample({ campaignId: "ext-3" })]],
      expectedRows: 3,
      assertNext: (reportCalls) => {
        expect(reportCalls).toHaveLength(2);
        // 第 1 页也带同一分页契约：否则第 2 页才出现的 page_size 可能改变偏移量导致静默跳行。
        expect(reportCalls[0]!.url).toContain("page=1");
        expect(reportCalls[0]!.url).toContain("page_size=500");
        expect(reportCalls[1]!.url).toContain("page=2");
        expect(reportCalls[1]!.url).toContain("page_size=500");
      },
    },
    authRetry: {
      build: (call, state) => {
        if (/\/backstage\/oauth\/token$/.test(call.url)) {
          state.auths += 1;
          return { ok: true, status: 200, body: json({ access_token: state.auths === 1 ? "tok-old" : "tok-new" }) };
        }
        state.reports += 1;
        if (state.reports === 1) return { ok: false, status: 401, body: "" };
        return {
          ok: true,
          status: 200,
          body: json({ results: [{ date: "2026-12-06", campaign: "ext-1", clicks: 1, spent: 1 }], recordCount: 1 }),
        };
      },
      assert: (calls, rows) => {
        const reports = calls.filter((c) => !/\/backstage\/oauth\/token$/.test(c.url));
        expect(reports).toHaveLength(2);
        expect(reports[0]!.headers.authorization).toBe("Bearer tok-old");
        expect(reports[1]!.headers.authorization).toBe("Bearer tok-new");
        expect(rows).toHaveLength(1);
      },
    },
  },
  {
    name: "Outbrain Amplify",
    kind: "outbrain",
    connector: createOutbrainConnector(),
    cfg: {
      kind: "outbrain",
      marketerId: "marketer-1",
      authMode: "token",
      secretRef: "OUTBRAIN_TOKEN",
      usernameRef: "OUTBRAIN_USER",
      passwordRef: "OUTBRAIN_PASSWORD",
    },
    secrets: {
      OUTBRAIN_TOKEN: "ob-token-secret",
      OUTBRAIN_USER: "user@example.com",
      OUTBRAIN_PASSWORD: "ob-pass-secret",
    },
    authMatch: /\/login$/,
    authResponse: () => ({ ok: true, status: 200, body: "new-ob-token" }),
    reportMatch: /\/reports\/marketers\/marketer-1\/campaigns\/periodic/,
    hasZone: false,
    hasCampaignName: false,
    buildPage: (rows, meta) => {
      const byCampaign = new Map<string, SampleRow[]>();
      for (const row of rows) byCampaign.set(row.campaignId, [...(byCampaign.get(row.campaignId) ?? []), row]);
      return json({
        campaignResults: [...byCampaign.entries()].map(([campaignId, list]) => ({
          campaignId,
          results: list.map((r) => ({
            metadata: { id: r.date, fromDate: r.date },
            metrics: {
              clicks: r.clicks,
              impressions: r.clicks * 10,
              spend: { amount: String(r.spend), currency: "USD" },
              conversions: r.conversions,
            },
          })),
        })),
        totalCampaigns: meta.totalRows,
      });
    },
    assertReportAuth: (call) => {
      expect(call.headers["OB-TOKEN-V1"]).toBe("ob-token-secret");
      expect(call.url).toContain("/reports/marketers/marketer-1/campaigns/periodic");
      expect(decodeURIComponent(call.url)).toContain("breakdown=daily");
      expect(decodeURIComponent(call.url)).toContain("from=2026-12-06");
    },
    pagination: {
      pages: [rangeRows(500, "c"), [sample({ campaignId: "c-500" })]],
      expectedRows: 501,
      assertNext: (reportCalls) => {
        expect(reportCalls).toHaveLength(2);
        expect(decodeURIComponent(reportCalls[1]!.url)).toContain("offset=500");
      },
    },
    authRetry: {
      build: (call, state) => {
        if (/\/login$/.test(call.url)) {
          state.auths += 1;
          return { ok: true, status: 200, body: "new-ob-token" };
        }
        state.reports += 1;
        if (state.reports === 1) return { ok: false, status: 401, body: "" };
        return {
          ok: true,
          status: 200,
          body: json({
            campaignResults: [
              {
                campaignId: "ext-1",
                results: [
                  {
                    metadata: { fromDate: "2026-12-06" },
                    metrics: { clicks: 1, spend: { amount: "1", currency: "USD" } },
                  },
                ],
              },
            ],
            totalCampaigns: 1,
          }),
        };
      },
      assert: (calls, rows) => {
        const login = calls.find((c) => /\/login$/.test(c.url));
        expect(login?.headers.authorization).toBe(`Basic ${btoa("user@example.com:ob-pass-secret")}`);
        const reports = calls.filter((c) => !/\/login$/.test(c.url));
        expect(reports).toHaveLength(2);
        expect(reports[0]!.headers["OB-TOKEN-V1"]).toBe("ob-token-secret");
        expect(reports[1]!.headers["OB-TOKEN-V1"]).toBe("new-ob-token");
        expect(rows).toHaveLength(1);
      },
    },
  },
  {
    name: "MGID v1",
    kind: "mgid",
    connector: createMgidConnector(),
    cfg: { kind: "mgid", accountId: "client-1", secretRef: "MGID_API_TOKEN" },
    secrets: { MGID_API_TOKEN: "mgid-token-secret" },
    reportMatch: /\/v1\/goodhits\/clients\/client-1\/statistics-reports/,
    hasZone: true,
    hasCampaignName: false,
    buildPage: (rows, meta) =>
      json({
        data: rows.map((r) => ({
          day: r.date,
          campaignId: r.campaignId,
          source: r.zoneId ?? "src-1",
          clicks: r.clicks,
          impressions: r.clicks * 10,
          spent: { amount: String(r.spend), currency: "USD" },
          conversionsBuy: r.conversions,
        })),
        count: meta.totalRows,
        limit: 1000,
        offset: (meta.page - 1) * 1000,
      }),
    assertReportAuth: (call) => {
      expect(call.headers.authorization).toBe("Bearer mgid-token-secret");
      const decoded = decodeURIComponent(call.url);
      expect(decoded).toContain("filters[dateRange][dateFrom]=2026-12-06T00:00:00.000Z");
      expect(decoded).toContain("filters[dateRange][dateTo]=2026-12-06T23:59:59.999Z");
      expect(decoded).toContain("dimensions[]=day");
      expect(decoded).toContain("dimensions[]=campaignId");
      expect(decoded).toContain("dimensions[]=source");
    },
    errorBody: json({ errors: ["[DATE_RANGE_EXCEEDS_LIMIT]"] }),
    errorError: /error response/,
    pagination: {
      pages: [rangeRows(1000, "m"), [sample({ campaignId: "m-1000" })]],
      expectedRows: 1001,
      assertNext: (reportCalls) => {
        expect(reportCalls).toHaveLength(2);
        expect(decodeURIComponent(reportCalls[1]!.url)).toContain("offset=1000");
      },
    },
    authRetry: {
      build: (call, state) => {
        state.reports += 1;
        return { ok: false, status: 401, body: json({ errors: ["Authentication token is missing"] }) };
      },
      assert: (calls) => {
        // 静态 token 无刷新流程：401 只请求一次并抛错，不重复打平台。
        expect(calls).toHaveLength(1);
      },
    },
    chunk: {
      range: { from: "2026-01-01", to: "2026-04-05" },
      expectedCalls: 2,
      windows: [
        ["2026-01-01", "2026-03-31"],
        ["2026-04-01", "2026-04-05"],
      ],
    },
  },
  {
    name: "Meta Graph Insights",
    kind: "meta",
    connector: createMetaConnector(),
    cfg: { kind: "meta", advertiserId: "act_123456", secretRef: "META_ACCESS_TOKEN" },
    secrets: { META_ACCESS_TOKEN: "meta-token-secret" },
    reportMatch: /\/v23\.0\/act_123456\/insights/,
    hasZone: false,
    hasCampaignName: true,
    buildPage: (rows, meta) =>
      json({
        data: rows.map((r) => ({
          campaign_id: r.campaignId,
          campaign_name: r.campaignName,
          date_start: r.date,
          date_stop: r.date,
          clicks: r.clicks,
          impressions: r.clicks * 10,
          spend: String(r.spend),
          account_currency: "USD",
          actions: r.conversions ? [{ action_type: "purchase", value: String(r.conversions) }] : [],
        })),
        paging: meta.hasMore
          ? {
              cursors: { after: `cursor-${meta.page + 1}` },
              next: "https://graph.facebook.com/next?access_token=LEAKED-NEXT",
            }
          : {},
      }),
    assertReportAuth: (call) => {
      expect(call.headers.authorization).toBe("Bearer meta-token-secret");
      expect(decodeURIComponent(call.url)).toContain("level=campaign");
      expect(decodeURIComponent(call.url)).toContain("time_increment=1");
      expect(call.url).not.toContain("meta-token-secret");
      expect(call.url).not.toContain("access_token=");
      expect(call.url).not.toContain("LEAKED-NEXT");
    },
    errorBody: json({ error: { code: 100, message: "Invalid parameter" } }),
    errorError: /error response \(code 100\)/,
    pagination: {
      pages: [[sample({ campaignId: "ext-1" })], [sample({ campaignId: "ext-2" })]],
      expectedRows: 2,
      assertNext: (reportCalls) => {
        expect(reportCalls).toHaveLength(2);
        expect(decodeURIComponent(reportCalls[1]!.url)).toContain("after=cursor-2");
      },
    },
    authRetry: {
      // Meta oauth 模式：401 → fb_exchange_token 换长期 token → 重试一次。
      build: () => ({ ok: false, status: 401, body: "" }),
      assert: () => {},
    },
  },
  {
    name: "TikTok Marketing API",
    kind: "tiktok",
    connector: createTikTokConnector(),
    cfg: { kind: "tiktok", advertiserId: "adv-1", secretRef: "TIKTOK_ACCESS_TOKEN" },
    secrets: { TIKTOK_ACCESS_TOKEN: "tt-token-secret" },
    reportMatch: /\/open_api\/v1\.3\/report\/integrated\/get\//,
    hasZone: false,
    hasCampaignName: false,
    buildPage: (rows, meta) =>
      json({
        code: 0,
        message: "OK",
        data: {
          list: rows.map((r) => ({
            dimensions: { campaign_id: r.campaignId, stat_time_day: r.date },
            metrics: {
              spend: String(r.spend),
              clicks: String(r.clicks),
              impressions: String(r.clicks * 10),
              conversion: String(r.conversions ?? 0),
            },
          })),
          page_info: {
            page: meta.page,
            page_size: 1000,
            total_number: meta.totalRows,
            total_page: meta.hasMore ? meta.page + 1 : meta.page,
          },
        },
      }),
    assertReportAuth: (call) => {
      expect(call.headers["Access-Token"]).toBe("tt-token-secret");
      expect(call.url).toContain("/open_api/v1.3/report/integrated/get/");
      const decoded = decodeURIComponent(call.url);
      expect(decoded).toContain('dimensions=["campaign_id","stat_time_day"]');
      expect(decoded).toContain('metrics=["spend","clicks","impressions","conversion"]');
      expect(decoded).toContain("report_type=BASIC");
      expect(decoded).toContain("data_level=AUCTION_CAMPAIGN");
      expect(decoded).toContain("advertiser_id=adv-1");
      expect(call.url).not.toContain("tt-token-secret");
    },
    errorBody: json({ code: 50001, message: "Some error" }),
    errorError: /error response \(code 50001\)/,
    pagination: {
      pages: [[sample({ campaignId: "ext-1" })], [sample({ campaignId: "ext-2" })]],
      expectedRows: 2,
      assertNext: (reportCalls) => {
        expect(reportCalls).toHaveLength(2);
        expect(decodeURIComponent(reportCalls[1]!.url)).toContain("page=2");
      },
    },
    authRetry: {
      build: () => ({ ok: false, status: 401, body: "" }),
      assert: () => {},
    },
    chunk: {
      range: { from: "2026-01-01", to: "2026-02-15" },
      expectedCalls: 2,
      windows: [
        ["2026-01-01", "2026-01-30"],
        ["2026-01-31", "2026-02-15"],
      ],
    },
  },
];

function reportCallsOf(spec: AdapterSpec, calls: MockCall[]): MockCall[] {
  return calls.filter((c) => !spec.authMatch || !spec.authMatch.test(c.url));
}

function pagesResponder(spec: AdapterSpec, pages: SampleRow[][]): Responder {
  let reportPage = 0;
  const totalRows = pages.reduce((sum, page) => sum + page.length, 0);
  return (call) => {
    if (spec.authMatch?.test(call.url)) {
      if (!spec.authResponse) throw new Error(`unexpected auth call for ${spec.name}`);
      spec.assertAuthCall?.(call);
      return spec.authResponse(call);
    }
    const rows = pages[Math.min(reportPage, pages.length - 1)] ?? [];
    const page = reportPage + 1;
    reportPage += 1;
    return {
      ok: true,
      status: 200,
      body: spec.buildPage(rows, { page, hasMore: reportPage < pages.length, totalRows }),
    };
  };
}

function expectMappedRow(rec: SourceCostRecord, spec: AdapterSpec, row: SampleRow): void {
  expect(rec).toMatchObject({
    date: row.date,
    externalCampaignId: row.campaignId,
    clicks: row.clicks,
    spend: row.spend,
    impressions: row.clicks * 10,
    currency: "USD",
    cpc: row.clicks > 0 ? Number((row.spend / row.clicks).toFixed(6)) : 0,
  });
  if (spec.hasCampaignName && row.campaignName) expect(rec.externalCampaignName).toBe(row.campaignName);
  if (row.conversions) expect(rec.conversions).toBe(row.conversions);
  if (spec.hasZone) expect(rec.zoneId).toBe(row.zoneId ?? "src-1");
  else expect(rec.zoneId).toBeUndefined();
}

describe("#1193 F2 成本适配器 mock 契约", () => {
  describe.each(ADAPTERS)("$name", (spec) => {
    it("maps vendor report rows with real auth shape and field mapping", async () => {
      const rows = [
        sample({ campaignId: "ext-1" }),
        sample({ campaignId: "ext-2", conversions: 0, clicks: 0, spend: 0 }),
      ];
      const { ctx, calls } = makeCtx(spec.secrets, pagesResponder(spec, [rows]));
      const result = await spec.connector.fetchCosts(spec.cfg, ctx, RANGE);
      expect(result).toHaveLength(2);
      expectMappedRow(result[0]!, spec, rows[0]!);
      expect(result[1]).toMatchObject({ externalCampaignId: "ext-2", clicks: 0, spend: 0, cpc: 0 });
      expect(result[1]!.conversions).toBeUndefined();
      const reports = reportCallsOf(spec, calls);
      expect(reports.length).toBeGreaterThanOrEqual(1);
      spec.assertReportAuth(reports[0]!);
    });

    it("paginates using platform cursor/offset and stops at exhaustion", async () => {
      const { pages, expectedRows, assertNext } = spec.pagination;
      const { ctx, calls } = makeCtx(spec.secrets, pagesResponder(spec, pages));
      const result = await spec.connector.fetchCosts(spec.cfg, ctx, RANGE);
      expect(result).toHaveLength(expectedRows);
      const reports = reportCallsOf(spec, calls);
      assertNext(reports);
    });

    it("retries 429 honoring Retry-After (max 2 retries) then succeeds", async () => {
      let reports = 0;
      const { ctx, calls, sleeps } = makeCtx(spec.secrets, (call) => {
        if (spec.authMatch?.test(call.url)) {
          spec.assertAuthCall?.(call);
          return spec.authResponse!(call);
        }
        reports += 1;
        if (reports === 1) return { ok: false, status: 429, body: "", headers: { "retry-after": "1" } };
        return { ok: true, status: 200, body: spec.buildPage([sample()], { page: 1, hasMore: false, totalRows: 1 }) };
      });
      const rows = await spec.connector.fetchCosts(spec.cfg, ctx, RANGE);
      expect(rows).toHaveLength(1);
      expect(reports).toBe(2);
      expect(sleeps).toEqual([1000]);
      expect(reportCallsOf(spec, calls)).toHaveLength(2);
    });

    it("surfaces 401/401xx (or performs a single refresh) and never logs secrets", async () => {
      const spyLog = vi.spyOn(console, "log").mockImplementation(() => {});
      const spyWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const spyErr = vi.spyOn(console, "error").mockImplementation(() => {});
      const state = { auths: 0, reports: 0, refreshes: 0 };
      const { ctx, calls } = makeCtx(spec.secrets, (call) => spec.authRetry.build(call, state));
      let errorMessage = "";
      if (spec.kind === "mgid") {
        await expect(spec.connector.fetchCosts(spec.cfg, ctx, RANGE)).rejects.toThrow(/HTTP 401/);
        spec.authRetry.assert(calls, []);
      } else if (spec.kind === "taboola" || spec.kind === "outbrain") {
        const rows = await spec.connector.fetchCosts(spec.cfg, ctx, RANGE);
        spec.authRetry.assert(calls, rows);
      } else {
        // Meta/TikTok 的刷新分支在下方独立用例覆盖；这里验证无刷新配置时 401 只打一次且不泄漏。
        const noRefreshCtx = makeCtx(spec.secrets, (call) => {
          if (spec.authMatch?.test(call.url)) return spec.authResponse!(call);
          return { ok: false, status: 401, body: "" };
        });
        await spec.connector.fetchCosts(spec.cfg, noRefreshCtx.ctx, RANGE).catch((e: Error) => {
          errorMessage = e.message;
        });
        expect(errorMessage).toMatch(/HTTP 401/);
        expect(reportCallsOf(spec, noRefreshCtx.calls)).toHaveLength(1);
      }
      const secrets = Object.values(spec.secrets);
      const everything = [
        errorMessage,
        ...spyLog.mock.calls.flat(),
        ...spyWarn.mock.calls.flat(),
        ...spyErr.mock.calls.flat(),
      ]
        .map((v) => String(v))
        .join("\n");
      for (const secret of secrets) expect(everything).not.toContain(secret);
      for (const call of reportCallsOf(spec, calls)) {
        for (const secret of secrets) expect(call.url).not.toContain(secret);
      }
      spyLog.mockRestore();
      spyWarn.mockRestore();
      spyErr.mockRestore();
    });

    it("handles empty body, malformed JSON and vendor error payloads gracefully", async () => {
      const empty = makeCtx(spec.secrets, (call) =>
        spec.authMatch?.test(call.url) ? spec.authResponse!(call) : { ok: true, status: 200, body: "" },
      );
      await expect(spec.connector.fetchCosts(spec.cfg, empty.ctx, RANGE)).resolves.toEqual([]);

      const malformed = makeCtx(spec.secrets, (call) =>
        spec.authMatch?.test(call.url)
          ? spec.authResponse!(call)
          : { ok: true, status: 200, body: "<html>gateway</html>" },
      );
      await expect(spec.connector.fetchCosts(spec.cfg, malformed.ctx, RANGE)).rejects.toThrow(/malformed JSON/);

      if (spec.errorBody) {
        const errored = makeCtx(spec.secrets, (call) =>
          spec.authMatch?.test(call.url) ? spec.authResponse!(call) : { ok: true, status: 200, body: spec.errorBody! },
        );
        await expect(spec.connector.fetchCosts(spec.cfg, errored.ctx, RANGE)).rejects.toThrow(spec.errorError!);
      }
    });

    it("caps rows at ctx.maxRows and rejects invalid ISO date ranges", async () => {
      const { ctx } = makeCtx(spec.secrets, pagesResponder(spec, [rangeRows(5, "row")]), { maxRows: 2 });
      const rows = await spec.connector.fetchCosts(spec.cfg, ctx, RANGE);
      expect(rows).toHaveLength(2);

      const invalid = makeCtx(spec.secrets, pagesResponder(spec, [[sample()]]));
      await expect(
        spec.connector.fetchCosts(spec.cfg, invalid.ctx, { from: "2026-02-31", to: "2026-03-01" }),
      ).rejects.toThrow(/invalid date range/);
      await expect(
        spec.connector.fetchCosts(spec.cfg, invalid.ctx, { from: "2026-12-07", to: "2026-12-06" }),
      ).rejects.toThrow(/invalid date range/);
    });
  });

  it("Meta oauth: 401 triggers single fb_exchange_token refresh and retries with new token", async () => {
    const spec = ADAPTERS.find((s) => s.kind === "meta")!;
    let reports = 0;
    let exchanges = 0;
    const cfg: TrafficSourceConnectorConfig = {
      kind: "meta",
      advertiserId: "act_123456",
      authMode: "oauth",
      secretRef: "META_ACCESS_TOKEN",
      usernameRef: "META_APP_ID",
      passwordRef: "META_APP_SECRET",
    };
    const secrets = { META_ACCESS_TOKEN: "meta-old", META_APP_ID: "app-id", META_APP_SECRET: "app-secret" };
    const { ctx, calls } = makeCtx(secrets, (call) => {
      if (call.url.includes("/oauth/access_token")) {
        exchanges += 1;
        return { ok: true, status: 200, body: json({ access_token: "meta-new", expires_in: 5184000 }) };
      }
      reports += 1;
      if (reports === 1) return { ok: false, status: 401, body: json({ error: { code: 190, message: "expired" } }) };
      return { ok: true, status: 200, body: spec.buildPage([sample()], { page: 1, hasMore: false, totalRows: 1 }) };
    });
    const rows = await spec.connector.fetchCosts(cfg, ctx, RANGE);
    expect(rows).toHaveLength(1);
    expect(exchanges).toBe(1);
    expect(reports).toBe(2);
    const exchange = calls.find((c) => c.url.includes("/oauth/access_token"))!;
    expect(exchange.method).toBe("POST");
    expect(exchange.url).not.toContain("client_secret");
    expect(exchange.url).not.toContain("fb_exchange_token");
    expect(exchange.headers["content-type"]).toContain("application/x-www-form-urlencoded");
    const decoded = decodeURIComponent(exchange.body ?? "");
    expect(decoded).toContain("grant_type=fb_exchange_token");
    expect(decoded).toContain("client_id=app-id");
    expect(decoded).toContain("client_secret=app-secret");
    expect(decoded).toContain("fb_exchange_token=meta-old");
    const reportReqs = calls.filter((c) => c.url.includes("/insights"));
    expect(reportReqs[0]!.headers.authorization).toBe("Bearer meta-old");
    expect(reportReqs[1]!.headers.authorization).toBe("Bearer meta-new");
  });

  it("TikTok oauth: 401 / code 40105 triggers single refresh_token exchange and retries", async () => {
    const spec = ADAPTERS.find((s) => s.kind === "tiktok")!;
    let reports = 0;
    let refreshes = 0;
    const cfg: TrafficSourceConnectorConfig = {
      kind: "tiktok",
      advertiserId: "adv-1",
      authMode: "oauth",
      secretRef: "TIKTOK_ACCESS_TOKEN",
      usernameRef: "TIKTOK_APP_ID",
      passwordRef: "TIKTOK_APP_SECRET",
      refreshTokenRef: "TIKTOK_REFRESH_TOKEN",
    };
    const secrets = {
      TIKTOK_ACCESS_TOKEN: "tt-old",
      TIKTOK_APP_ID: "tt-app",
      TIKTOK_APP_SECRET: "tt-secret",
      TIKTOK_REFRESH_TOKEN: "tt-refresh",
    };
    const { ctx, calls } = makeCtx(secrets, (call) => {
      if (call.url.includes("/oauth2/access_token/")) {
        refreshes += 1;
        return {
          ok: true,
          status: 200,
          body: json({ code: 0, data: { access_token: "tt-new", refresh_token: "tt-refresh-2" } }),
        };
      }
      reports += 1;
      if (reports === 1) return { ok: true, status: 200, body: json({ code: 40105, message: "access token expired" }) };
      return { ok: true, status: 200, body: spec.buildPage([sample()], { page: 1, hasMore: false, totalRows: 1 }) };
    });
    const rows = await spec.connector.fetchCosts(cfg, ctx, RANGE);
    expect(rows).toHaveLength(1);
    expect(refreshes).toBe(1);
    expect(reports).toBe(2);
    const refreshCall = calls.find((c) => c.url.includes("/oauth2/access_token/"))!;
    expect(refreshCall.method).toBe("POST");
    expect(JSON.parse(refreshCall.body!)).toEqual({
      app_id: "tt-app",
      secret: "tt-secret",
      refresh_token: "tt-refresh",
    });
    const reportReqs = calls.filter((c) => c.url.includes("/report/integrated/get/"));
    expect(reportReqs[0]!.headers["Access-Token"]).toBe("tt-old");
    expect(reportReqs[1]!.headers["Access-Token"]).toBe("tt-new");
  });

  it("Taboola token mode uses Bearer access token without calling OAuth; invalid API version / missing IDs fail clearly", async () => {
    const spec = ADAPTERS.find((s) => s.kind === "taboola")!;
    const tokenCtx = makeCtx({ TABOOLA_ACCESS_TOKEN: "prefetched-token" }, (call) =>
      call.url.includes("/reports/")
        ? {
            ok: true,
            status: 200,
            body: json({ results: [{ date: "2026-12-06", campaign: "ext-1", clicks: 2, spent: 1 }], recordCount: 1 }),
          }
        : { ok: false, status: 500, body: "" },
    );
    const rows = await spec.connector.fetchCosts(
      { kind: "taboola", accountId: "acct-1", authMode: "token", secretRef: "TABOOLA_ACCESS_TOKEN" },
      tokenCtx.ctx,
      RANGE,
    );
    expect(rows).toHaveLength(1);
    expect(tokenCtx.calls).toHaveLength(1);
    expect(tokenCtx.calls[0]!.headers.authorization).toBe("Bearer prefetched-token");
    await expect(
      spec.connector.fetchCosts({ kind: "taboola", authMode: "client_credentials" }, tokenCtx.ctx, RANGE),
    ).rejects.toThrow(/accountId/);
  });

  it("Meta normalizes bare numeric advertiserId to act_<digits> and rejects invalid IDs", async () => {
    const spec = ADAPTERS.find((s) => s.kind === "meta")!;
    const { ctx, calls } = makeCtx({ META_ACCESS_TOKEN: "meta-token-secret" }, pagesResponderForMeta(spec));
    const rows = await spec.connector.fetchCosts(
      { kind: "meta", advertiserId: "123456", secretRef: "META_ACCESS_TOKEN" },
      ctx,
      RANGE,
    );
    expect(rows).toHaveLength(1);
    expect(calls[0]!.url).toContain("/v23.0/act_123456/insights");
    const bad = makeCtx({ META_ACCESS_TOKEN: "meta-token-secret" }, pagesResponderForMeta(spec));
    await expect(
      spec.connector.fetchCosts(
        { kind: "meta", advertiserId: "not-an-account", secretRef: "META_ACCESS_TOKEN" },
        bad.ctx,
        RANGE,
      ),
    ).rejects.toThrow(/advertiserId/);
  });

  it("MGID and TikTok chunk long date ranges at platform limits (90d / 30d)", async () => {
    for (const kind of ["mgid", "tiktok"] as const) {
      const spec = ADAPTERS.find((s) => s.kind === kind)!;
      expect(spec.chunk).toBeTruthy();
      const { ctx, calls } = makeCtx(spec.secrets, () => ({
        ok: true,
        status: 200,
        body:
          kind === "mgid"
            ? json({ data: [], count: 0 })
            : json({ code: 0, data: { list: [], page_info: { total_page: 0 } } }),
      }));
      const rows = await spec.connector.fetchCosts(spec.cfg, ctx, spec.chunk!.range);
      expect(rows).toEqual([]);
      expect(calls).toHaveLength(spec.chunk!.expectedCalls);
      for (const [index, [from, to]] of spec.chunk!.windows.entries()) {
        const decoded = decodeURIComponent(calls[index]!.url);
        const fromToken = kind === "mgid" ? "dateFrom]=" : "start_date=";
        expect(decoded).toContain(`${fromToken}${from}`);
        expect(decoded).toContain(to);
      }
    }
  });

  it("shared retry helper exhausts 429 after 2 retries and 5xx backs off exponentially (Taboola)", async () => {
    const spec = ADAPTERS.find((s) => s.kind === "taboola")!;
    let attempts = 0;
    const always429 = makeCtx(spec.secrets, (call) => {
      if (spec.authMatch?.test(call.url)) return spec.authResponse!(call);
      attempts += 1;
      return { ok: false, status: 429, body: "" };
    });
    await expect(spec.connector.fetchCosts(spec.cfg, always429.ctx, RANGE)).rejects.toThrow(/HTTP 429/);
    expect(attempts).toBe(3); // 1 次原始 + 2 次重试
    expect(always429.sleeps).toEqual([250, 500]);

    let reportTries = 0;
    const flaky = makeCtx(spec.secrets, (call) => {
      if (spec.authMatch?.test(call.url)) return spec.authResponse!(call);
      reportTries += 1;
      if (reportTries <= 2) return { ok: false, status: 503, body: "" };
      return {
        ok: true,
        status: 200,
        body: json({ results: [{ date: "2026-12-06", campaign: "ext-1", clicks: 1, spent: 1 }], recordCount: 1 }),
      };
    });
    const rows = await spec.connector.fetchCosts(spec.cfg, flaky.ctx, RANGE);
    expect(rows).toHaveLength(1);
    expect(reportTries).toBe(3);
    expect(flaky.sleeps).toEqual([250, 500]);
  });

  it("adapter request timeout aborts a hung fetch without leaking credentials", async () => {
    const spec = ADAPTERS.find((s) => s.kind === "mgid")!;
    const slowCtx: SourceFetchContext = {
      fetch: () => new Promise(() => {}),
      resolveSecret: (ref) => spec.secrets[ref],
      maxRows: 100,
      requestTimeoutMs: 15,
      sleep: async () => {},
    };
    const started = Date.now();
    await expect(spec.connector.fetchCosts(spec.cfg, slowCtx, RANGE)).rejects.toThrow(/timed out after 15ms/);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("mgid accepts success payloads that carry errors: null or errors: []", async () => {
    const spec = ADAPTERS.find((s) => s.kind === "mgid")!;
    for (const errorsValue of [null, []]) {
      const { ctx } = makeCtx(spec.secrets, () => ({
        ok: true,
        status: 200,
        body: json({ data: [{ day: "2026-12-06", campaignId: "m-1", clicks: 1, spent: 2 }], errors: errorsValue }),
      }));
      const rows = await spec.connector.fetchCosts(spec.cfg, ctx, RANGE);
      expect(rows).toHaveLength(1);
    }
  });

  it("transport errors redact URLs and OAuth query secrets before they can reach lastSyncSummary", async () => {
    const { redactTransportError } = await import("./adapters/http");
    const raw =
      "Failed to parse URL from https://graph.facebook.com/v23.0/oauth/access_token?client_id=abc&client_secret=sup3r-secret&fb_exchange_token=tok-123: invalid";
    const redacted = redactTransportError(raw);
    expect(redacted).not.toContain("sup3r-secret");
    expect(redacted).not.toContain("tok-123");
    expect(redacted).not.toContain("graph.facebook.com");
    expect(redacted).toContain("[url]");

    // 真实路径：baseUrl 非法导致 fetch 抛出含完整 URL 的异常 → 适配器错误不得回显凭据。
    const spec = ADAPTERS.find((s) => s.kind === "meta")!;
    const leakCtx: SourceFetchContext = {
      fetch: async (url) => {
        throw new TypeError(`Failed to parse URL from ${url}`);
      },
      resolveSecret: (ref) => spec.secrets[ref],
      maxRows: 100,
      requestTimeoutMs: 200,
      sleep: async () => {},
    };
    await expect(
      spec.connector.fetchCosts(
        { ...spec.cfg, baseUrl: "https://graph.facebook.com/v23.0/oauth/access_token?client_secret=leak-me&x=1" },
        leakCtx,
        RANGE,
      ),
    ).rejects.toSatisfy((error: Error) => !error.message.includes("leak-me") && error.message.includes("meta"));
  });
});

function pagesResponderForMeta(spec: AdapterSpec): Responder {
  return () => ({
    ok: true,
    status: 200,
    body: spec.buildPage([sample()], { page: 1, hasMore: false, totalRows: 1 }),
  });
}

describe("date-range helpers", () => {
  it("validates real ISO dates and chunks closed ranges", async () => {
    const { chunkDateRange, isValidIsoDate } = await import("./adapters/date-range");
    expect(isValidIsoDate("2026-12-06")).toBe(true);
    expect(isValidIsoDate("2026-02-31")).toBe(false);
    expect(isValidIsoDate("2026-12-06T00:00:00Z")).toBe(false);
    expect(chunkDateRange({ from: "2026-01-01", to: "2026-01-30" }, 30)).toEqual([
      { from: "2026-01-01", to: "2026-01-30" },
    ]);
    expect(chunkDateRange({ from: "2026-01-01", to: "2026-01-31" }, 30)).toEqual([
      { from: "2026-01-01", to: "2026-01-30" },
      { from: "2026-01-31", to: "2026-01-31" },
    ]);
  });
});
