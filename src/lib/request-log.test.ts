import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import { SLOW_REQUEST_MS, shouldLogRequest } from "./request-log";

const log = vi.spyOn(console, "log").mockImplementation(() => {});
const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
let app: typeof import("../app").app;

beforeAll(async () => {
  // Import after installing the spy: Hono's default logger captures console.log at construction.
  app = (await import("../app")).app;
});
beforeEach(() => {
  log.mockClear();
  errorLog.mockClear();
});
afterAll(() => {
  log.mockRestore();
  errorLog.mockRestore();
});

function requestLog(sink = log) {
  expect(sink).toHaveBeenCalledTimes(1);
  const record = sink.mock.calls[0][0] as Record<string, unknown>;
  // #298：reason 为真实分支的可读文本（见 log-reasons.ts），每次请求必带。
  expect(Object.keys(record).sort()).toEqual(["durationMs", "event", "method", "reason", "route", "status"]);
  expect(record).toMatchObject({ event: "request", durationMs: expect.any(Number) });
  expect(Number.isFinite(record.durationMs)).toBe(true);
  expect(record.durationMs).toBeGreaterThanOrEqual(0);
  return record;
}

describe("application request logs", () => {
  it("does not emit a request log for fast successful requests (cost: Workers Logs events)", async () => {
    const res = await app.request("/api/health?postback_key=query-secret-sentinel", {}, { ENVIRONMENT: "test" });
    expect(res.status).toBe(200);
    expect(log).not.toHaveBeenCalledWith(expect.objectContaining({ event: "request" }));
    expect(JSON.stringify(log.mock.calls)).not.toContain("query-secret-sentinel");
  });

  it("decides which requests must be logged: errors and slow requests only", () => {
    expect(shouldLogRequest(302, 40)).toBe(false);
    expect(shouldLogRequest(200, SLOW_REQUEST_MS - 1)).toBe(false);
    expect(shouldLogRequest(200, SLOW_REQUEST_MS)).toBe(true);
    expect(shouldLogRequest(404, 5)).toBe(true);
    expect(shouldLogRequest(429, 5)).toBe(true);
    expect(shouldLogRequest(500, 5)).toBe(true);
    expect(SLOW_REQUEST_MS).toBe(1000);
  });

  it("does not log click tokens or attribution query values", async () => {
    const res = await app.request("/c/click-token-sentinel?sub_id_1=attribution-sentinel", {}, {});
    expect(res.status).toBe(422);
    const output = JSON.stringify(log.mock.calls);
    expect(output).not.toContain("click-token-sentinel");
    expect(output).not.toContain("attribution-sentinel");
    expect(requestLog()).toMatchObject({ method: "GET", route: "/c/:token", status: 422 });
  });

  it("never logs postback keys, authorization headers or body", async () => {
    const env = {
      POSTBACK_KEY: "configured-postback-sentinel",
      POSTBACK_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
    } as unknown as Env;
    const res = await app.request(
      "/api/postback?key=query-key-sentinel",
      {
        method: "POST",
        headers: { authorization: "Bearer header-secret-sentinel", "content-type": "application/json" },
        body: JSON.stringify({ clickId: "body-secret-sentinel" }),
      },
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false, status: 200, logical_status: 401 });
    expect(JSON.stringify(log.mock.calls)).not.toContain("sentinel");
  });

  it("uses the registered template when authentication stops before the handler", async () => {
    const res = await app.request("/api/admin/flows/private-id-sentinel?key=private-query-sentinel", {}, {});
    expect(res.status).toBe(401);
    expect(JSON.stringify(log.mock.calls)).not.toContain("sentinel");
    expect(requestLog()).toMatchObject({ route: "/api/admin/flows/:id", status: 401 });
  });

  it("does not expose unmatched paths", async () => {
    const res = await app.request("/unknown/private-path-sentinel?key=private-query-sentinel", {}, {});
    expect(res.status).toBe(404);
    expect(JSON.stringify(log.mock.calls)).not.toContain("sentinel");
    expect(requestLog()).toMatchObject({ route: "unmatched", status: 404 });
  });

  it("preserves handled server failures without logging credentials", async () => {
    const res = await app.request(
      "/api/admin/flows/private-id-sentinel",
      { headers: { authorization: "Bearer header-secret-sentinel" } },
      {},
    );
    expect(res.status).toBe(500);
    expect(JSON.stringify(log.mock.calls) + JSON.stringify(errorLog.mock.calls)).not.toContain("sentinel");
    expect(requestLog(errorLog)).toMatchObject({ route: "/api/admin/flows/:id", status: 500 });
  });

  // #298：request log 的 reason 必须来自实际响应分支（log-reasons.ts），不虚构步骤。
  describe("pipeline branch reasons (#298)", () => {
    it("labels invalid click tokens with the actual verification branch", async () => {
      const res = await app.request("/c/reason-sentinel", {}, {});
      expect(res.status).toBe(422);
      expect(requestLog()).toMatchObject({
        route: "/c/:token",
        status: 422,
        reason: "Click token missing or invalid",
      });
    });

    it("labels unmatched routes without inventing a pipeline cause", async () => {
      const res = await app.request("/unknown/reason-sentinel", {}, {});
      expect(res.status).toBe(404);
      expect(requestLog()).toMatchObject({ route: "unmatched", status: 404, reason: "No route matched" });
    });

    it("labels failed postback authentication with the ingest branch", async () => {
      const env = {
        POSTBACK_KEY: "configured-postback-sentinel",
        POSTBACK_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
      } as unknown as Env;
      const res = await app.request(
        "/api/postback",
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({}) },
        env,
      );
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        ok: false,
        status: 200,
        logical_status: 401,
        error: "missing postback key",
      });
    });
  });
});
