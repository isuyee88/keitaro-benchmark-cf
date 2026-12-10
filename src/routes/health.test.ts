import { describe, expect, it, vi } from "vitest";
import { health } from "./health";

function env(versionMetadata?: { id: string; tag: string; timestamp: string }) {
  return {
    ENVIRONMENT: "preview",
    DB: {
      prepare: vi.fn(() => ({
        bind: vi.fn(() => ({ first: vi.fn().mockResolvedValue({ value: "1.4.0" }) })),
      })),
    },
    ...(versionMetadata ? { CF_VERSION_METADATA: versionMetadata } : {}),
  };
}

describe("GET /api/health", () => {
  it("reports the compiled Landing reader and defaults publication to the compatibility floor", async () => {
    const response = await health.request("/", {}, env() as never);
    expect(await response.json()).toMatchObject({ landingDeliveryProtocol: { reader: 2, publisher: 1 } });
  });
  it("reports only a valid explicit v2 publisher and never accepts a configured reader override", async () => {
    const configured = { ...env(), LANDING_DELIVERY_PUBLISHER: "2", LANDING_DELIVERY_READER: "99" };
    const response = await health.request("/", {}, configured as never);
    expect(await response.json()).toMatchObject({ landingDeliveryProtocol: { reader: 2, publisher: 2 } });
  });
  it("reports degraded 503 health when the database request fails", async () => {
    const response = await health.request("/", {}, {
      ENVIRONMENT: "preview",
      DB: {
        prepare: () => {
          throw new Error("database unavailable");
        },
      },
    } as never);

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ status: "degraded", db: "error" });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("reports degraded 503 health when the SELECT 1 probe times out", async () => {
    vi.useFakeTimers();
    try {
      const responsePromise = health.request("/", {}, {
        ENVIRONMENT: "preview",
        DB: {
          prepare: () => ({
            bind: () => ({ first: () => new Promise(() => {}) }),
            first: () => new Promise(() => {}),
          }),
        },
      } as never);
      await vi.advanceTimersByTimeAsync(1000);
      const response = await responsePromise;
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ status: "degraded", db: "error" });
      expect(response.headers.get("cache-control")).toContain("no-store");
    } finally {
      vi.useRealTimers();
    }
  });

  it("runs a lightweight SELECT 1 probe before reading schema_version", async () => {
    const prepared: string[] = [];
    const response = await health.request("/", {}, {
      ENVIRONMENT: "preview",
      DB: {
        prepare: (sql: string) => {
          prepared.push(sql);
          return {
            bind: () => ({ first: vi.fn().mockResolvedValue({ value: "1.4.0" }) }),
            first: vi.fn().mockResolvedValue({ "1": 1 }),
          };
        },
      },
    } as never);

    expect(response.status).toBe(200);
    expect(prepared[0]).toBe("SELECT 1");
    expect(await response.json()).toMatchObject({ status: "ok", db: "1.4.0" });
  });

  it("keeps 200 degraded response when DB binding is absent in stub environments", async () => {
    const response = await health.request("/", {}, { ENVIRONMENT: "test" } as never);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "degraded", db: "unbound" });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("exposes only Cloudflare version metadata and preserves health fields", async () => {
    const response = await health.request(
      "/",
      {},
      env({
        id: "version-123",
        tag: "gh-abcdef123456",
        timestamp: "2026-11-09T01:02:03.000Z",
        unexpected: "must not leak",
      } as never) as never,
    );
    const body = await response.json();

    expect(body).toMatchObject({
      status: "ok",
      version: "0.1.0",
      environment: "preview",
      db: "1.4.0",
      cloudflareVersion: {
        id: "version-123",
        tag: "gh-abcdef123456",
        timestamp: "2026-11-09T01:02:03.000Z",
      },
    });
    expect(body).not.toHaveProperty("cloudflareVersion.unexpected");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("keeps local health responses working when the metadata binding is absent", async () => {
    const response = await health.request("/", {}, env() as never);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "ok", environment: "preview", db: "1.4.0" });
    expect(body).not.toHaveProperty("cloudflareVersion");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});
