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
  it("returns 200 JSON edge timing metadata from request.cf (no IP/UA/cookie)", async () => {
    const req = new Request("https://track.test/api/collect/ping");
    (req as unknown as { cf: Record<string, unknown> }).cf = {
      clientTcpRtt: 12,
      clientQuicRtt: 0,
      httpProtocol: "HTTP/2",
      colo: "AMS",
      asn: 136199,
      asOrganization: "CHINANET Guangdong province network",
    };
    const res = await app.request(req, undefined, { DB: null as never, ENVIRONMENT: "test" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      clientTcpRtt: 12,
      clientQuicRtt: 0,
      httpProtocol: "HTTP/2",
      colo: "AMS",
      asn: "136199",
      asOrganization: "CHINANET Guangdong province network",
    });
  });

  it("returns 200 with nulls when request.cf is absent", async () => {
    const res = await app.request("/api/collect/ping", {}, { DB: null as never, ENVIRONMENT: "test" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      clientTcpRtt: null,
      clientQuicRtt: null,
      httpProtocol: null,
      colo: null,
      asn: null,
      asOrganization: null,
    });
  });
});
