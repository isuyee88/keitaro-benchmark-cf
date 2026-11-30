import { afterAll, beforeAll, describe, expect, it, vi, afterEach } from "vitest";

import { app } from "../app";
import { JWT_TTL_SECONDS, signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { edgeCacheDouble, resetEdgeCache, withEdgeCache } from "../lib/testing/edge-cache-double";
vi.mock("../lib/edge-cache", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/edge-cache")>()),
  edgeCache: () => edgeCacheDouble.kv,
}));
afterEach(resetEdgeCache);

const SECRET = "test-admin-secret-0123456789abcdef";
const since = "2026-11-01T00:00:00Z";
const until = "2026-11-02T00:00:00Z";
const endpoints = [
  `/api/report?campaign=1&since_iso=${since}`,
  `/api/report/?campaign=1&since_iso=${since}`,
  `/api/report/over?dim=campaignId&since_iso=${since}`,
  `/api/report/over?dim=campaignId&since_iso=${since}&until_iso=${until}`,
  `/api/report/over?bucket=hour&since_iso=${since}`,
  `/api/report/group?dims=campaignId&since_iso=${since}`,
  `/api/report/networks?since_iso=${since}`,
  `/api/report/range?dim=country&since_iso=${since}&until_iso=${until}`,
  `/api/stats/summary?since_iso=${since}`,
  "/api/attribution?clickId=nonexistent-test-click",
  "/api/runtime/custom-metrics",
  "/api/runtime/geo-profiles",
];

describe("#230 report access boundary", () => {
  let token: string;
  let wrongSignature: string;
  let malformedSignature: string;
  let expired: string;
  beforeAll(async () => {
    token = (await signJwt("admin", SECRET)).token;
    wrongSignature = (await signJwt("admin", "different-test-signing-secret-00000")).token;
    malformedSignature = token.split(".").slice(0, 2).join(".") + ".%%%";
    expired = (await signJwt("admin", SECRET, Date.now() - (JWT_TTL_SECONDS + 1) * 1000)).token;
  });

  for (const path of endpoints) {
    for (const credential of ["absent", "bad", "wrong-signature", "malformed-signature", "expired"] as const) {
      it(`${credential} cannot read ${path}, even with a populated KV`, async () => {
        const tokens = {
          absent: undefined,
          bad: "nope",
          "wrong-signature": wrongSignature,
          "malformed-signature": malformedSignature,
          expired,
        };
        const bearer = tokens[credential];
        const query = vi.fn().mockResolvedValue({ data: [] });
        const prepare = vi.fn();
        const get = vi.fn().mockResolvedValue({ ok: true, revenue: 123 });
        const settingsGet = vi.fn().mockResolvedValue(null);
        const response = await app.request(
          path,
          {
            headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
          },
          {
            ADMIN_JWT_SECRET: SECRET,
            ANALYTICS_SQL: { query },
            DB: { prepare },
            ...withEdgeCache({ get }),
            DOMAIN_CONFIG_CACHE: { get: settingsGet },
          } as any,
        );
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ ok: false, status: 401, error: "unauthorized" });
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(query).not.toHaveBeenCalled();
        expect(prepare).not.toHaveBeenCalled();
        expect(get).not.toHaveBeenCalled();
        expect(settingsGet).not.toHaveBeenCalled();
      });
    }
  }

  let database: Awaited<ReturnType<typeof createTestD1>>;
  beforeAll(async () => {
    database = await createTestD1();
  });
  afterAll(() => database.close());

  for (const path of endpoints.filter((path) => !path.startsWith("/api/report/?"))) {
    it(`admin reads ${path} with no-store before and after warming internal KV`, async () => {
      const entries = new Map<string, string>();
      const get = vi.fn(async (key: string) => (entries.has(key) ? JSON.parse(entries.get(key)!) : null));
      const query = vi.fn().mockResolvedValue({ data: [] });
      const env = {
        ADMIN_JWT_SECRET: SECRET,
        ANALYTICS_SQL: { query },
        DB: database,
        ...withEdgeCache({
          get,
          put: vi.fn(async (key: string, value: string) => {
            entries.set(key, value);
          }),
        }),
        DOMAIN_CONFIG_CACHE: { get: vi.fn().mockResolvedValue(null) },
      } as any;
      const request = { headers: { authorization: `Bearer ${token}` } };
      const cold = await app.request(path, request, env);
      expect(cold.status).toBe(200);
      expect(cold.headers.get("cache-control")).toBe("no-store");
      const body = await cold.json();
      const calls = query.mock.calls.length;
      const warm = await app.request(path, request, env);
      expect(warm.status).toBe(200);
      expect(warm.headers.get("cache-control")).toBe("no-store");
      expect(await warm.json()).toEqual(body);
      if (path.startsWith("/api/report") || path.startsWith("/api/stats")) {
        expect(entries.size).toBeGreaterThan(0);
        expect(query.mock.calls.length).toBe(calls);
      }
      const reads = get.mock.calls.length;
      const anonymous = await app.request(path, {}, env);
      expect(anonymous.status).toBe(401);
      expect(anonymous.headers.get("cache-control")).toBe("no-store");
      expect(get.mock.calls.length).toBe(reads);
    });
  }

  it("anonymous HEAD and invalid query cannot bypass report authentication", async () => {
    for (const path of endpoints) {
      const response = await app.request(path, { method: "HEAD" }, {});
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    expect((await app.request("/api/report/over?dim=bad", {}, {})).status).toBe(401);
  });

  it("admin validation and source failures remain no-store", async () => {
    const cases = [
      ["/api/report/over?dim=invalid", 400],
      ["/api/stats/summary?since_iso=bad", 400],
      ["/api/report/networks", 503],
      ["/api/report?campaign=1", 502],
      ["/api/stats/summary", 502],
    ] as const;
    for (const [path, status] of cases) {
      const response = await app.request(path, { headers: { authorization: `Bearer ${token}` } }, {
        ADMIN_JWT_SECRET: SECRET,
        ANALYTICS_SQL: { query: vi.fn().mockRejectedValue(new Error("test source unavailable")) },
        DB: path === "/api/report/networks" ? undefined : database,
      } as any);
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  for (const path of [endpoints[0], endpoints[7], endpoints[8]]) {
    it(`admin can read ${path} when internal KV fails without enabling HTTP caches`, async () => {
      const get = vi.fn().mockRejectedValue(new Error("test KV unavailable"));
      const put = vi.fn().mockRejectedValue(new Error("test KV unavailable"));
      const response = await app.request(path, { headers: { authorization: `Bearer ${token}` } }, {
        ADMIN_JWT_SECRET: SECRET,
        ANALYTICS_SQL: { query: vi.fn().mockResolvedValue({ data: [] }) },
        DB: database,
        ...withEdgeCache({ get, put }),
      } as any);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(get).toHaveBeenCalled();
      expect(put).toHaveBeenCalled();
    });
  }

  it("currency and branding metadata remain intentionally public", async () => {
    const env = { DOMAIN_CONFIG_CACHE: { get: vi.fn().mockResolvedValue(null) } } as any;
    expect((await app.request("/api/runtime/currency", {}, env)).status).toBe(200);
    expect((await app.request("/api/branding", {}, env)).status).toBe(200);
  });
});
