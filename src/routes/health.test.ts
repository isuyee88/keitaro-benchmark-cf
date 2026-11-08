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
  } as never;
}

describe("GET /api/health", () => {
  it("reports degraded health when the database request fails", async () => {
    const response = await health.request("/", {}, {
      ENVIRONMENT: "preview",
      DB: {
        prepare: () => {
          throw new Error("database unavailable");
        },
      },
    } as never);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "degraded", db: "unreachable" });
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
      } as never),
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
    const response = await health.request("/", {}, env());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ status: "ok", environment: "preview", db: "1.4.0" });
    expect(body).not.toHaveProperty("cloudflareVersion");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });
});
