import { describe, it, expect, beforeEach } from "vitest";
import { app } from "../src/app";

// M1 单元测试：health 路由（纯 Hono app.request，不落真实 DB）。
// 注意：测试环境没有 c.env.DB binding → 返回 degraded(unbound) 且 200；DB 绑定存在但探测失败 → 503。
describe("GET /api/health", () => {
  it("returns 200 with status field", async () => {
    const res = await app.request("/api/health", {}, { DB: null as never, ENVIRONMENT: "test" });
    expect(res.status).toBe(200);
    // 探针要求实时，不进入任何缓存层
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, string>;
    expect(["ok", "degraded"]).toContain(body["status"]);
    expect(body["version"]).toBe("0.1.0");
    expect(body["ts"]).toBeTruthy();
  });

  it("degraded and still 200 when DB binding is absent", async () => {
    const res = await app.request("/api/health", {}, { DB: null as never, ENVIRONMENT: "test" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, string>;
    expect(body["status"]).toBe("degraded");
    expect(body["db"]).toBe("unbound");
  });

  it("returns 503 degraded when DB binding is present but unreachable", async () => {
    const failingDb = {
      prepare: () => {
        throw new Error("d1 down");
      },
    } as never;
    const res = await app.request("/api/health", {}, { DB: failingDb, ENVIRONMENT: "test" });
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, string>;
    expect(body["status"]).toBe("degraded");
    expect(body["db"]).toBe("error");
  });

  it("responds 404 on unknown api path (not swallowed by assets)", async () => {
    const res = await app.request("/api/nope", {}, { DB: null as never, ENVIRONMENT: "test" });
    expect(res.status).toBe(404);
  });
});

// #974 S1：D1 用量归因默认关闭；仅当 header 与 D1_USAGE_TOKEN 完全一致时才包装并回响应头。
describe("D1 usage attribution (opt-in)", () => {
  const fakeDb = {
    prepare: () => ({
      bind: () => ({ first: async () => ({ value: "1.0.0" }) }),
      first: async () => ({ value: "1.0.0" }),
    }),
  } as never;

  it("无 token 时即使带 header 也不包装", async () => {
    const res = await app.request(
      "/api/health",
      { headers: { "x-d1-usage": "tok" } },
      {
        DB: fakeDb,
        ENVIRONMENT: "test",
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-d1-usage")).toBeNull();
  });

  it("token 不匹配时不包装", async () => {
    const res = await app.request(
      "/api/health",
      { headers: { "x-d1-usage": "wrong" } },
      {
        DB: fakeDb,
        D1_USAGE_TOKEN: "tok",
        ENVIRONMENT: "test",
      },
    );
    expect(res.headers.get("x-d1-usage")).toBeNull();
  });

  it("header 与 token 一致时回 x-d1-usage 与 Server-Timing", async () => {
    const res = await app.request(
      "/api/health",
      { headers: { "x-d1-usage": "tok" } },
      {
        DB: fakeDb,
        D1_USAGE_TOKEN: "tok",
        ENVIRONMENT: "test",
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("x-d1-usage")).toMatch(/^q=\d+ r=\d+ w=\d+$/);
    expect(res.headers.get("server-timing") ?? "").toContain("db;desc=");
    const body = (await res.json()) as Record<string, string>;
    expect(body["db"]).toBe("1.0.0");
  });
});
