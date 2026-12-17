/**
 * config-parse.test.ts —— #1193 F2 新适配器配置解析/校验/往返测试（经真实 Admin 路由 + D1 凭据库）。
 *
 * 覆盖：必需 ID、authMode 平台白名单、apiVersion 白名单/格式、refreshTokenRef、合法 ID 格式、
 * 内联凭据加密（绝不回显明文）、campaignMap 省略保留/null 清空、旧 3 个适配器向后兼容、非法日期回落。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../../../app";
import { signJwt } from "../../../lib/jwt";
import { createTestD1 } from "../../../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
const SOURCE_ID = "1";

const NEW_KIND_PAYLOADS: Array<{ kind: string; payload: Record<string, unknown>; expected: Record<string, unknown> }> =
  [
    {
      kind: "taboola",
      payload: {
        kind: "taboola",
        accountId: "acct-1",
        authMode: "client_credentials",
        usernameRef: "TABOOLA_CLIENT_ID",
        passwordRef: "TABOOLA_CLIENT_SECRET",
        secretRef: "TABOOLA_ACCESS_TOKEN",
      },
      expected: { accountId: "acct-1", authMode: "client_credentials" },
    },
    {
      kind: "outbrain",
      payload: { kind: "outbrain", marketerId: "marketer-1", authMode: "token", secretRef: "OUTBRAIN_TOKEN" },
      expected: { marketerId: "marketer-1", authMode: "token" },
    },
    {
      kind: "mgid",
      payload: { kind: "mgid", accountId: "client-1", secretRef: "MGID_API_TOKEN" },
      expected: { accountId: "client-1" },
    },
    {
      kind: "meta",
      payload: {
        kind: "meta",
        advertiserId: "act_123456",
        authMode: "oauth",
        apiVersion: "v23.0",
        usernameRef: "META_APP_ID",
        passwordRef: "META_APP_SECRET",
        secretRef: "META_ACCESS_TOKEN",
      },
      expected: { advertiserId: "act_123456", authMode: "oauth", apiVersion: "v23.0" },
    },
    {
      kind: "tiktok",
      payload: {
        kind: "tiktok",
        advertiserId: "adv-123",
        authMode: "oauth",
        apiVersion: "v1.3",
        refreshTokenRef: "TIKTOK_REFRESH_TOKEN",
        usernameRef: "TIKTOK_APP_ID",
        passwordRef: "TIKTOK_APP_SECRET",
        secretRef: "TIKTOK_ACCESS_TOKEN",
      },
      expected: {
        advertiserId: "adv-123",
        authMode: "oauth",
        apiVersion: "v1.3",
        refreshTokenRef: "TIKTOK_REFRESH_TOKEN",
      },
    },
  ];

describe("#1193 F2 连接器配置解析/校验", () => {
  let DB: any;
  let kvStore: Map<string, string>;
  let authHeader: { authorization: string };

  beforeEach(async () => {
    DB = await createTestD1();
    kvStore = new Map();
    const { token } = await signJwt("admin", SECRET);
    authHeader = { authorization: `Bearer ${token}` };
  });

  afterEach(() => {
    DB.close();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function env(extra: Record<string, unknown> = {}) {
    return {
      DB,
      ADMIN_JWT_SECRET: SECRET,
      DOMAIN_CONFIG_CACHE: {
        get: async (k: string) => kvStore.get(k) ?? null,
        put: async (k: string, v: string) => {
          kvStore.set(k, v);
        },
        delete: async (k: string) => kvStore.delete(k),
      },
      ...extra,
    } as any;
  }

  function put(body: Record<string, unknown>, environment = env()) {
    return app.request(
      `/api/admin/sources/${SOURCE_ID}/cost-connector`,
      { method: "PUT", headers: { ...authHeader, "content-type": "application/json" }, body: JSON.stringify(body) },
      environment,
    );
  }

  function get(environment = env()) {
    return app.request(`/api/admin/sources/${SOURCE_ID}/cost-connector`, { headers: authHeader }, environment);
  }

  it.each(NEW_KIND_PAYLOADS)(
    "saves and round-trips $kind fields + encrypted credentials without echoing secrets",
    async ({ payload, expected }) => {
      const inline = {
        apiToken: "inline-token-secret-123",
        username: "inline-user-secret-456",
        password: "inline-pass-secret-789",
        refreshToken: "inline-refresh-secret-000",
      };
      const res = await put({ ...payload, ...inline, campaignMap: { "ext-1": "7" } });
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.ok).toBe(true);
      expect(body.connector).toMatchObject({ ...expected, campaignMap: { "ext-1": "7" } });
      expect(body.credential).toMatchObject({ hasStoredCredential: true });
      for (const secret of Object.values(inline)) {
        expect(JSON.stringify(body)).not.toContain(secret);
      }
      // GET 配置同样不返回明文；字段完整往返。
      const read = await get();
      expect(read.status).toBe(200);
      const readBody = (await read.json()) as any;
      expect(readBody.connector).toMatchObject({ ...expected, campaignMap: { "ext-1": "7" } });
      expect(readBody.credential).toMatchObject({ hasStoredCredential: true });
      for (const secret of Object.values(inline)) expect(JSON.stringify(readBody)).not.toContain(secret);
      // 明文凭据不进 KV 配置。
      const kvRaw = [...kvStore.values()].join("\n");
      for (const secret of Object.values(inline)) expect(kvRaw).not.toContain(secret);
    },
  );

  it.each([
    ["taboola", {}],
    ["outbrain", {}],
    ["mgid", {}],
    ["meta", {}],
    ["tiktok", {}],
  ])("rejects %s without its required target id", async (kind, extra) => {
    const res = await put({ kind, ...extra });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error).toMatch(/requires/);
  });

  it("validates authMode per platform and rejects unknown/unsupported modes", async () => {
    const cases: Array<Record<string, unknown>> = [
      { kind: "taboola", accountId: "acct-1", authMode: "oauth" },
      { kind: "taboola", accountId: "acct-1", authMode: "bogus" },
      { kind: "outbrain", marketerId: "mk-1", authMode: "client_credentials" },
      { kind: "mgid", accountId: "client-1", authMode: "oauth" },
      { kind: "meta", advertiserId: "act_1", authMode: "password" },
      { kind: "tiktok", advertiserId: "adv-1", authMode: "client_credentials" },
      { kind: "trillion", authMode: "token" },
    ];
    for (const body of cases) {
      const res = await put(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
  });

  it("validates apiVersion format and platform whitelist", async () => {
    for (const body of [
      { kind: "meta", advertiserId: "act_1", apiVersion: "23.0" },
      { kind: "meta", advertiserId: "act_1", apiVersion: "v23.0.1" },
      { kind: "tiktok", advertiserId: "adv-1", apiVersion: "1.3" },
      { kind: "taboola", accountId: "acct-1", apiVersion: "v1.0" },
      { kind: "outbrain", marketerId: "mk-1", apiVersion: "v0.1" },
    ]) {
      const res = await put(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await put({ kind: "meta", advertiserId: "act_1", apiVersion: "v24.0" })).status).toBe(200);
  });

  it("validates target id formats (Meta ad account, Taboola account, TikTok advertiser) and refreshTokenRef", async () => {
    for (const body of [
      { kind: "meta", advertiserId: "not-an-account" },
      { kind: "meta", advertiserId: "act_abc" },
      { kind: "taboola", accountId: "bad id!" },
      { kind: "tiktok", advertiserId: "adv 1" },
      { kind: "mgid", accountId: "x".repeat(65) },
      { kind: "tiktok", advertiserId: "adv-1", refreshTokenRef: "bad ref!" },
    ]) {
      const res = await put(body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    // Meta 接受纯数字与 act_<digits>。
    expect((await put({ kind: "meta", advertiserId: "1234567890" })).status).toBe(200);
  });

  it("keeps existing 3 adapters backward compatible (no new fields emitted, no authMode required)", async () => {
    for (const payload of [
      { kind: "trillion", secretRef: "TRILLION_API_KEY", currency: "usd" },
      { kind: "activerevenue", usernameRef: "activerevenue_USER", passwordRef: "activerevenue_password" },
      { kind: "propellerads", secretRef: "SSP_API_TOKEN" },
    ]) {
      const res = await put(payload);
      expect(res.status, JSON.stringify(payload)).toBe(200);
      const cfg = ((await res.json()) as any).connector;
      expect(cfg.kind).toBe(payload.kind);
      expect(cfg.accountId).toBeUndefined();
      expect(cfg.marketerId).toBeUndefined();
      expect(cfg.advertiserId).toBeUndefined();
      expect(cfg.authMode).toBeUndefined();
      expect(cfg.apiVersion).toBeUndefined();
      expect(cfg.refreshTokenRef).toBeUndefined();
    }
  });

  it("campaignMap round-trips for a new adapter: omit preserves, null clears, invalid rejected", async () => {
    const base = { kind: "outbrain", marketerId: "mk-1", secretRef: "OUTBRAIN_TOKEN" };
    expect((await put({ ...base, campaignMap: { "ext-1": "7" } })).status).toBe(200);
    // 省略 campaignMap：保留既有映射。
    expect((await put({ ...base, currency: "eur" })).status).toBe(200);
    expect(((await (await get()).json()) as any).connector).toMatchObject({
      currency: "EUR",
      campaignMap: { "ext-1": "7" },
    });
    // null：清空。
    expect((await put({ ...base, campaignMap: null })).status).toBe(200);
    expect(((await (await get()).json()) as any).connector.campaignMap).toBeUndefined();
    // 非法：400。
    expect((await put({ ...base, campaignMap: { "ext-1": 7 } })).status).toBe(400);
    expect((await put({ ...base, campaignMap: ["ext-1"] })).status).toBe(400);
  });

  it("sync-costs falls back to a valid window for non-existent ISO dates (2026-02-31) instead of sending garbage", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(String(url));
        return {
          ok: true,
          status: 200,
          headers: new Headers(),
          text: async () => JSON.stringify({ data: [], count: 0 }),
        };
      }),
    );
    const environment = env({ MGID_API_TOKEN: "mgid-token" });
    expect((await put({ kind: "mgid", accountId: "client-1", secretRef: "MGID_API_TOKEN" }, environment)).status).toBe(
      200,
    );
    const res = await app.request(
      `/api/admin/sources/${SOURCE_ID}/sync-costs`,
      {
        method: "POST",
        headers: { ...authHeader, "content-type": "application/json" },
        body: JSON.stringify({ apply: true, from: "2026-02-31", to: "2026-13-40" }),
      },
      environment,
    );
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    const decoded = decodeURIComponent(calls[0]!);
    const fromMatch = /filters\[dateRange\]\[dateFrom\]=(\d{4}-\d{2}-\d{2})T/.exec(decoded);
    const toMatch = /filters\[dateRange\]\[dateTo\]=(\d{4}-\d{2}-\d{2})T/.exec(decoded);
    expect(fromMatch?.[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(toMatch?.[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(fromMatch![1]! <= toMatch![1]!).toBe(true);
    expect(decoded).not.toContain("2026-02-31");
  });
});
