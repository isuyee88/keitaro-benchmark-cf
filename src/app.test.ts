import { describe, it, expect, beforeEach } from "vitest";
import { app } from "../src/app";

// M1 单元测试：health 路由（纯 Hono app.request，不落真实 DB）。
// 注意：测试环境没有 c.env.DB binding → DB 走 catch 分支，应返回 degraded 且 200。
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

  it("degraded and still 200 when DB unreachable", async () => {
    const res = await app.request("/api/health", {}, { DB: null as never, ENVIRONMENT: "test" });
    const body = (await res.json()) as Record<string, string>;
    expect(body["db"]).toBe("unreachable");
  });

  it("responds 404 on unknown api path (not swallowed by assets)", async () => {
    const res = await app.request("/api/nope", {}, { DB: null as never, ENVIRONMENT: "test" });
    expect(res.status).toBe(404);
  });
});

describe("GET /api/collect/ping", () => {
  it("returns 204 no-store with Server-Timing edge marker and no body", async () => {
    const res = await app.request("/api/collect/ping", {}, { DB: null as never, ENVIRONMENT: "test" });
    expect(res.status).toBe(204);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("server-timing")).toContain("edge;dur=0");
    expect(await res.text()).toBe("");
  });
});
