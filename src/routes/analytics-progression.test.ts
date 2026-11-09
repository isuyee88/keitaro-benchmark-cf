import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";

const path = "/api/admin/analytics/progression";
const secret = "test-progression-admin-secret-000000";
let authorization: string;
beforeAll(async () => {
  authorization = `Bearer ${(await signJwt("admin", secret)).token}`;
});
function env(environment = "preview") {
  return {
    ADMIN_JWT_SECRET: secret,
    ENVIRONMENT: environment,
    CF_VERSION_METADATA: { id: "version-246", tag: "test", timestamp: "2026-11-10T00:00:00Z", private: "hidden" },
    ADMIN_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
    ANALYTICS_SQL: {
      query: vi.fn().mockResolvedValue({
        data: [{ events: 0, landingViews: 0, offerVisits: 0 }],
        rows: 1,
        statistics: { elapsed_ms: 1, rows_read: 0, bytes_read: 0 },
      }),
    },
    PROGRESSION_AE: { writeDataPoint: vi.fn() },
    CLICK_AE: { writeDataPoint: vi.fn() },
    DB: { prepare: vi.fn() },
    DOMAIN_CONFIG_CACHE: { get: vi.fn(), put: vi.fn() },
  };
}
function request(
  suffix: string,
  e: ReturnType<typeof env>,
  method = "GET",
  headers = { authorization },
  body?: string,
) {
  return app.request(path + suffix, { method, headers, body }, e as never);
}

describe("#246 authenticated progression foundation", () => {
  it.each([
    ["/status", "GET"],
    ["/probe", "POST"],
  ])("authenticates before touching any resource %s", async (suffix, method) => {
    for (const header of [{}, { authorization: "Bearer forged" }]) {
      const e = env();
      const response = await request(suffix, e, method, header as never);
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
      expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
    }
  });

  it("returns a real query result with enabled capture explicitly absent and no private rows", async () => {
    const e = env();
    const response = await request("/status", e);
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      ok: true,
      queryState: "ready",
      captureState: "not_enabled",
      datasetRole: "preview",
      workerVersion: { id: "version-246", tag: "test", timestamp: "2026-11-10T00:00:00Z" },
    });
    expect(body).not.toHaveProperty("workerVersion.private");
    expect(body).not.toHaveProperty("events");
    expect(e.ANALYTICS_SQL.query).toHaveBeenCalledTimes(1);
    expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
    expect(e.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
    expect(e.DB.prepare).not.toHaveBeenCalled();
    expect(e.DOMAIN_CONFIG_CACHE.get).not.toHaveBeenCalled();
    expect(e.DOMAIN_CONFIG_CACHE.put).not.toHaveBeenCalled();
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("submits exactly two fixed Preview-only points and GET observes only this probe", async () => {
    const e = env();
    const response = await request("/probe", e, "POST");
    const body = (await response.json()) as { probeId: string };
    expect(response.status).toBe(202);
    expect(body).toMatchObject({ ok: true, pointsSubmitted: 2, ingestion: "unconfirmed", captureState: "not_enabled" });
    expect(body.probeId).toMatch(/^[0-9a-f-]{36}$/);
    expect(e.PROGRESSION_AE.writeDataPoint).toHaveBeenCalledTimes(2);
    const points = e.PROGRESSION_AE.writeDataPoint.mock.calls.map(([point]) => point);
    expect(points.map((point) => point.blobs[1])).toEqual(["landing_view", "offer_visit"]);
    expect(points.map((point) => point.blobs[11])).toEqual([`probe:${body.probeId}`, `probe:${body.probeId}`]);
    expect(points[0].blobs[2]).not.toBe(points[1].blobs[2]);
    expect(points[0].blobs[3]).toBe(points[1].blobs[3]);
    expect(points[0].blobs[9]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(points[0].blobs[9]).toBe(points[1].blobs[9]);
    expect([points[0].blobs[4], points[0].blobs[3], body.probeId]).not.toContain(points[0].blobs[9]);
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    expect(e.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
    const status = await request(`/status?probe_id=${body.probeId}`, e);
    expect(await status.json()).toMatchObject({ probe: { state: "pending", landingViews: 0, offerVisits: 0 } });
    expect(e.PROGRESSION_AE.writeDataPoint).toHaveBeenCalledTimes(2);
  });

  it("accepts a closed zero-byte HTTP stream and still submits only the two server-fixed points", async () => {
    const e = env();
    const body = new ReadableStream<Uint8Array>({ start: (controller) => controller.close() });
    const r = new Request(`http://localhost${path}/probe`, {
      method: "POST",
      headers: { authorization, "content-length": "0" },
      body,
      duplex: "half",
    } as RequestInit);
    const response = await app.fetch(r, e as never);
    expect(response.status).toBe(202);
    expect(e.PROGRESSION_AE.writeDataPoint).toHaveBeenCalledTimes(2);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it.each(["prod", "staging", "unknown"])("%s returns 404 before reading any stream body", async (name) => {
    const e = env(name);
    const r = new Request(`http://localhost${path}/probe`, {
      method: "POST",
      headers: { authorization },
      body: new ReadableStream<Uint8Array>({ pull() {} }),
      duplex: "half",
    } as RequestInit);
    const body = vi.spyOn(r, "body", "get");
    const response = await app.fetch(r, e as never);
    expect(response.status).toBe(404);
    expect(body).not.toHaveBeenCalled();
    expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
    expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it.each(["nonempty", "empty-then-content", "error"])(
    "rejects a %s HTTP body before limiter, writer or query access",
    async (bodyKind) => {
      const e = env();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          if (bodyKind === "error") controller.error(new Error("private transport error"));
          else {
            if (bodyKind === "empty-then-content") controller.enqueue(new Uint8Array());
            controller.enqueue(new Uint8Array([1]));
            controller.close();
          }
        },
      });
      const r = new Request(`http://localhost${path}/probe`, {
        method: "POST",
        headers: { authorization, "transfer-encoding": "chunked" },
        body,
        duplex: "half",
      } as RequestInit);
      const response = await app.fetch(r, e as never);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ ok: false, reason: "invalid_probe_request" });
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
      expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    },
  );

  it.each(["prod", "staging", "production", "unknown", "", "local-dev"])(
    "authenticated %s probe returns 404 before any write or query",
    async (name) => {
      const e = env(name);
      const response = await request("/probe", e, "POST");
      expect(response.status).toBe(404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
      expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
    },
  );

  it.each([
    "?dataset=production",
    "?since_iso=2020-01-01",
    "?probe_id=bad",
    "?probe_id=x&probe_id=y",
    "?probe_id=63bbce50-868b-4a2b-b02f-a44b9ddedbd0&probe_id=63bbce50-868b-4a2b-b02f-a44b9ddedbd0",
  ])("rejects arbitrary status query %s without querying", async (query) => {
    const e = env();
    expect((await request(`/status${query}`, e)).status).toBe(400);
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
    expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it("disallows probe_id on production and any probe body/query", async () => {
    for (const name of ["prod", "staging"]) {
      const e = env(name);
      expect((await request("/status?probe_id=63bbce50-868b-4a2b-b02f-a44b9ddedbd0", e)).status).toBe(400);
      expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
      expect(e.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
      expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
    }
    expect((await request("/probe?points=100", env(), "POST")).status).toBe(400);
    const preview = env();
    expect((await request("/probe", preview, "POST", { authorization }, "{}")).status).toBe(400);
    expect(preview.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it("omits unavailable version metadata and fails closed for missing probe binding", async () => {
    const e = env();
    const noVersion = { ...e, CF_VERSION_METADATA: undefined } as never;
    expect(await (await request("/status", noVersion)).json()).toMatchObject({ workerVersion: null });
    const missingWriter = { ...env(), PROGRESSION_AE: undefined } as never;
    const response = await request("/probe", missingWriter, "POST");
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ reason: "binding_missing", captureState: "not_enabled" });
  });

  it("reports an unknown environment as unavailable without SQL or AE access", async () => {
    const e = env("unknown");
    const response = await request("/status", e);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      queryState: "unavailable",
      reason: "environment_unknown",
      datasetRole: null,
    });
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it.each([
    ["/status", "GET"],
    ["/probe", "POST"],
  ])("limits %s without query/write and fails closed on limiter errors", async (suffix, method) => {
    const e = env();
    e.ADMIN_RATE_LIMITER.limit.mockResolvedValue({ success: false });
    const limited = await request(suffix, e, method);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("60");
    e.ADMIN_RATE_LIMITER.limit.mockRejectedValue(new Error("secret limiter error"));
    const failed = await request(suffix, e, method);
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("secret");
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it("returns unavailable when the production dataset is not materialized, without guessing errors", async () => {
    const e = env("prod");
    e.ANALYTICS_SQL.query.mockRejectedValue(new Error("dataset missing private token"));
    const response = await request("/status", e);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      ok: false,
      queryState: "unavailable",
      captureState: "not_enabled",
      reason: "query_failed",
    });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(e.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it("does not retry a failed Preview writer or claim two submitted points", async () => {
    const e = env();
    e.PROGRESSION_AE.writeDataPoint
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error("private binding error");
      });
    const response = await request("/probe", e, "POST");
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ ok: false, reason: "write_failed", captureState: "not_enabled" });
    expect(body).not.toHaveProperty("pointsSubmitted");
    expect(e.PROGRESSION_AE.writeDataPoint).toHaveBeenCalledTimes(2);
    expect(e.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });
});
