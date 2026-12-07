// runtime.test.ts —— 公开展示投影（币种 + 报表时区）：默认值 / KV 快照 / 坏数据降级 / 设置写穿链路。
import { describe, it, expect } from "vitest";

import { app } from "../app";
import { adminRequest } from "../lib/testing/admin-request";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";

function envWith(cached?: string | null) {
  return {
    ENVIRONMENT: "test",
    DOMAIN_CONFIG_CACHE: {
      get: async () => cached ?? null,
    },
  } as any;
}

describe("GET /api/runtime/currency", () => {
  it("无快照 → USD，且不保留可能过期的 HTTP 投影", async () => {
    const res = await app.request("/api/runtime/currency", {}, envWith(null));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, currency: "USD", timezone: "Asia/Shanghai", moneyDecimals: 2 });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("KV 快照 → 返回设置币种", async () => {
    const cached = JSON.stringify({ version: 1, main: { currency: "EUR" } });
    const res = await app.request("/api/runtime/currency", {}, envWith(cached));
    expect(await res.json()).toEqual({ ok: true, currency: "EUR", timezone: "Asia/Shanghai", moneyDecimals: 2 });
  });

  it("坏 JSON → 默认 USD（不 5xx）", async () => {
    const res = await app.request("/api/runtime/currency", {}, envWith("{bad"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, currency: "USD", timezone: "Asia/Shanghai", moneyDecimals: 2 });
  });

  it("PUT /api/admin/settings/main → 写穿 KV → 公开投影立即更新", async () => {
    const DB = await createTestD1();
    const kv = new Map<string, string>();
    const env = {
      ENVIRONMENT: "test",
      DB,
      ADMIN_JWT_SECRET: SECRET,
      POSTBACK_KEY: "test-postback-key",
      DOMAIN_CONFIG_CACHE: {
        get: async (key: string) => kv.get(key) ?? null,
        put: async (key: string, value: string) => {
          kv.set(key, value);
        },
      },
    } as any;
    const { token } = await signJwt("admin", SECRET);

    const put = await app.request(
      "/api/admin/settings/main",
      {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({ currency: "EUR", moneyDecimals: 4 }),
      },
      env,
    );
    expect(put.status).toBe(200);

    const res = await app.request("/api/runtime/currency", {}, env);
    expect(await res.json()).toEqual({ ok: true, currency: "EUR", timezone: "Asia/Shanghai", moneyDecimals: 4 });
  });

  it("报表时区与币种同一次读取返回（#463：图表轴按报表时区渲染）", async () => {
    const cached = JSON.stringify({ version: 1, main: { currency: "EUR", reportTimezone: "America/Los_Angeles" } });
    const res = await app.request("/api/runtime/currency", {}, envWith(cached));
    expect(await res.json()).toEqual({ ok: true, currency: "EUR", timezone: "America/Los_Angeles", moneyDecimals: 2 });
  });
});

describe("GET /api/runtime/custom-metrics", () => {
  it("无快照 → 空列表，且不保留可能过期的 HTTP 投影", async () => {
    const res = await adminRequest("/api/runtime/custom-metrics", {}, envWith(null));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, items: [] });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("KV 快照 → 返回指标定义（只投影报表需要的字段）", async () => {
    const cached = JSON.stringify({
      version: 1,
      customMetrics: [
        { id: "m1", name: "EPC", formula: "revenue / clicks", format: "money", decimals: 3 },
        { id: "m2", name: "Profit%", formula: "profit / revenue", format: "percent", decimals: 1 },
      ],
    });
    const res = await adminRequest("/api/runtime/custom-metrics", {}, envWith(cached));
    expect(await res.json()).toEqual({
      ok: true,
      items: [
        { id: "m1", name: "EPC", formula: "revenue / clicks", format: "money", decimals: 3, highlighting: [] },
        { id: "m2", name: "Profit%", formula: "profit / revenue", format: "percent", decimals: 1, highlighting: [] },
      ],
    });
  });

  it("KV 里的历史脏公式不会下发：整段回落到默认空列表（服务端也不执行公式）", async () => {
    // 绕过 PUT 校验直接写进 KV 的脏数据。读取时过同一份 schema，非法公式整段丢弃，
    // 报表页只会看到空列表，不会拿到一条 "clicks; DROP TABLE offers" 的列。
    const cached = JSON.stringify({
      version: 1,
      customMetrics: [
        { id: "m3", name: "Legacy", formula: "clicks; DROP TABLE offers", format: "number", decimals: 0 },
      ],
    });
    const res = await adminRequest("/api/runtime/custom-metrics", {}, envWith(cached));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, items: [] });
  });

  it("坏 JSON → 空列表（不 5xx）", async () => {
    const res = await adminRequest("/api/runtime/custom-metrics", {}, envWith("{bad"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, items: [] });
  });

  it("保存自定义指标后公开投影立即更新（写穿链路）", async () => {
    const DB = await createTestD1();
    const kv = new Map<string, string>();
    const env = {
      ENVIRONMENT: "test",
      DB,
      ADMIN_JWT_SECRET: SECRET,
      POSTBACK_KEY: "test-postback-key",
      DOMAIN_CONFIG_CACHE: {
        get: async (key: string) => kv.get(key) ?? null,
        put: async (key: string, value: string) => {
          kv.set(key, value);
        },
      },
    } as any;
    const { token } = await signJwt("admin", SECRET);

    const put = await app.request(
      "/api/admin/settings/custom_metrics",
      {
        method: "PUT",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          items: [{ id: "m1", name: "EPC", formula: "revenue / clicks", format: "money", decimals: 2 }],
        }),
      },
      env,
    );
    expect(put.status).toBe(200);

    const body = (await (await adminRequest("/api/runtime/custom-metrics", {}, env)).json()) as any;
    // #48：运行时投影含 highlighting 默认 []（schema default 补齐）。
    expect(body.items).toEqual([
      { id: "m1", name: "EPC", formula: "revenue / clicks", format: "money", decimals: 2, highlighting: [] },
    ]);
  });
});
