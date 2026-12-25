import { describe, expect, it, vi } from "vitest";
import { clickApp } from "./app-click";
import { createTestD1 } from "./lib/testing/sqlite-d1";
import type { Env } from "./types";

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    ENVIRONMENT: "preview",
    ...overrides,
  } as Env;
}

/** Simulates a workerd Service Binding Response whose headers throw on mutation. */
function makeImmutableResponse(body: string, init: ResponseInit = {}): Response {
  const res = new Response(body, init);
  const frozen = res.headers;
  const immutable = new Proxy(frozen, {
    get(target, prop, receiver) {
      if (prop === "set" || prop === "append" || prop === "delete") {
        return () => {
          throw new TypeError("Can't modify immutable headers.");
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  Object.defineProperty(res, "headers", { value: immutable });
  return res;
}

describe("src/app-click (Worker A slim data-plane router)", () => {
  it("serves /api/health directly without calling ADMIN_WORKER and sets Cache-Control: no-store", async () => {
    const adminFetch = vi.fn(async () => new Response("from-admin", { status: 200 }));
    const res = await clickApp.request(
      "https://p.isuyee.com/api/health",
      undefined,
      makeEnv({ ADMIN_WORKER: { fetch: adminFetch } as never }),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({ status: "degraded", db: "unbound" });
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("emits opt-in x-d1-usage attribution on Worker A local /api/health when token matches", async () => {
    const db = await createTestD1();
    try {
      const res = await clickApp.request(
        "https://p.isuyee.com/api/health",
        { headers: { "x-d1-usage": "secret-token" } },
        makeEnv({ DB: db, D1_USAGE_TOKEN: "secret-token" }),
      );
      expect(res.status).toBe(200);
      expect(res.headers.get("x-d1-usage")).toMatch(/q=\d+/);
    } finally {
      db.close();
    }
  });

  it("rejects scanner probes with fast 404 before forwarding to ADMIN_WORKER", async () => {
    const adminFetch = vi.fn(async () => new Response("should-not-hit", { status: 200 }));
    const env = makeEnv({ ADMIN_WORKER: { fetch: adminFetch } as never });
    for (const path of ["/.env", "/wp-login.php", "/_profiler/phpinfo", "/config.yml"]) {
      const res = await clickApp.request(`https://p.isuyee.com${path}`, undefined, env);
      expect(res.status).toBe(404);
    }
    expect(adminFetch).not.toHaveBeenCalled();
  });

  it("forwards control-plane API, reports, demo, and SPA requests to ADMIN_WORKER safely even with immutable headers", async () => {
    const adminFetch = vi.fn(async (req: Request) => {
      const url = new URL(req.url);
      return makeImmutableResponse(JSON.stringify({ forwarded: url.pathname }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const env = makeEnv({ ADMIN_WORKER: { fetch: adminFetch } as never });
    for (const path of ["/api/admin/settings", "/api/report", "/api/rum", "/lp/smart-offer-demo", "/campaigns"]) {
      const res = await clickApp.request(`https://p.isuyee.com${path}`, undefined, env);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ forwarded: path });
      if (path.startsWith("/api/")) {
        expect(res.headers.get("cache-control")).toBe("no-store");
      }
    }
    expect(adminFetch).toHaveBeenCalledTimes(5);
  });

  it("enforces tracking-domain adminDashboardAllowed=false before forwarding SPA routes to ADMIN_WORKER", async () => {
    const db = await createTestD1();
    try {
      await db
        .prepare(
          "INSERT INTO domains(id,hostname,status,cf_status,admin_dashboard,allow_indexing,catch_not_found,https_only) VALUES(1,'track.example','active','attached',0,0,0,0)",
        )
        .run();
      const adminFetch = vi.fn(async () => makeImmutableResponse("asset-body", { status: 200 }));
      const env = makeEnv({
        DB: db,
        ADMIN_WORKER: { fetch: adminFetch } as never,
      });
      const spaRes = await clickApp.request("https://track.example/campaigns", undefined, env);
      expect(spaRes.status).toBe(404);
      expect(adminFetch).not.toHaveBeenCalled();

      // Static assets still pass through with X-Robots-Tag: noindex copied from host policy
      const assetRes = await clickApp.request("https://track.example/assets/app.js", undefined, env);
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get("x-robots-tag")).toBe("noindex");
      expect(adminFetch).toHaveBeenCalledTimes(1);
    } finally {
      db.close();
    }
  });

  it("returns 404 when ADMIN_WORKER is unbound for unmatched routes", async () => {
    const res = await clickApp.request("https://p.isuyee.com/api/admin/settings", undefined, makeEnv());
    expect(res.status).toBe(404);
  });

  it("falls back to ASSETS on GET SPA routes when ADMIN_WORKER returns 503 or is unbound", async () => {
    const adminFetch = vi.fn(async () => new Response("Service unavailable", { status: 503 }));
    const assetsFetch = vi.fn(async () =>
      makeImmutableResponse("<!doctype html><div id='root'></div>", {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
      }),
    );

    const localPreviewRes = await clickApp.request(
      "http://localhost:8787/login",
      undefined,
      makeEnv({
        ADMIN_WORKER: { fetch: adminFetch } as never,
        ASSETS: { fetch: assetsFetch } as never,
      }),
    );
    expect(localPreviewRes.status).toBe(200);
    expect(await localPreviewRes.text()).toContain("id='root'");
    expect(adminFetch).toHaveBeenCalledTimes(1);
    expect(assetsFetch).toHaveBeenCalledTimes(1);

    const previewUnboundRes = await clickApp.request(
      "https://preview.example/offers?x=1",
      undefined,
      makeEnv({ ASSETS: { fetch: assetsFetch } as never }),
    );
    expect(previewUnboundRes.status).toBe(200);
    expect(assetsFetch).toHaveBeenCalledTimes(2);
  });

  it("does not fall back to ASSETS for /api/* routes when ADMIN_WORKER returns 503", async () => {
    const adminFetch = vi.fn(async () => new Response("Service unavailable", { status: 503 }));
    const assetsFetch = vi.fn(async () => new Response("should-not-hit", { status: 200 }));
    const res = await clickApp.request(
      "http://localhost:8787/api/admin/settings",
      undefined,
      makeEnv({
        ADMIN_WORKER: { fetch: adminFetch } as never,
        ASSETS: { fetch: assetsFetch } as never,
      }),
    );
    expect(res.status).toBe(503);
    expect(assetsFetch).not.toHaveBeenCalled();
  });
});
