import { beforeEach, describe, expect, it } from "vitest";
import { app } from "../../app";
import { generateApiKey, hashApiKey } from "../../lib/api-key-auth";
import { createTestD1 } from "../../lib/testing/sqlite-d1";
import type { Env } from "../../types";

async function seedKey(db: Awaited<ReturnType<typeof createTestD1>>, name: string, scope: string): Promise<string> {
  const { token, keyPrefix } = generateApiKey();
  const hash = await hashApiKey(token);
  await db
    .prepare(
      "INSERT INTO service_api_keys (id, name, scope, key_hash, key_prefix, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'test', ?)",
    )
    .bind(crypto.randomUUID(), name, scope, hash, keyPrefix, new Date().toISOString())
    .run();
  return token;
}

function makeMemoryKv() {
  const store = new Map<string, string>();
  return {
    store,
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  };
}

describe("Next-Gen v2 Bundles Publish & Canary Health (/api/v1/bundles/:campaignId/publish & /api/v1/health/canary)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let KV: ReturnType<typeof makeMemoryKv>;
  let readToken: string;
  let operateToken: string;

  beforeEach(async () => {
    DB = await createTestD1();
    KV = makeMemoryKv();
    KV.store.set("livecfg:v1:version", "v1");
    readToken = await seedKey(DB, "canary-read", "agent:read");
    operateToken = await seedKey(DB, "canary-op", "agent:operate");

    await DB.prepare(
      "INSERT INTO campaigns (id, name, state, alias, updated_at) VALUES (59, 'Camp 59', 'active', 'c59', '2026-12-12T00:00:00.000Z')",
    ).run();
    await DB.prepare(
      "INSERT INTO offers (id, name, url, status, payout, currency, updated_at) VALUES (259, 'Offer 259', 'https://offer.example/259?subid={subid}', 'active', 1.5, 'USD', '2026-12-12T00:00:00.000Z')",
    ).run();
    await DB.prepare(
      "INSERT INTO flows (id, campaign_id, name, state, position, weight, is_default, offer_id) VALUES (359, 59, 'Default Flow', 'active', 0, 100, 1, 259)",
    ).run();
  });

  function makeEnv(extra: Partial<Env> = {}): Env {
    return {
      DB,
      DOMAIN_CONFIG_CACHE: KV,
      ENVIRONMENT: "prod",
      CLICK_KERNEL_MODE: "canary",
      CLICK_KERNEL_CANARY_CAMPAIGNS: "59",
      CLICK_KERNEL_BLOCKED_OFFERS: "999",
      CF_VERSION_METADATA: { id: "ver-test-123", tag: "gh-test-sha", timestamp: "2026-12-12T00:00:00Z" },
      ...extra,
    } as unknown as Env;
  }

  it("GET /api/v1/health/canary enforces agent:read and returns version, clickKernelMode, canaryCampaigns, and SLO targets", async () => {
    const anon = await app.request("/api/v1/health/canary", {}, makeEnv());
    expect(anon.status).toBe(401);

    const res = await app.request(
      "/api/v1/health/canary",
      { headers: { Authorization: `Bearer ${readToken}` } },
      makeEnv(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as {
      ok: boolean;
      data: {
        environment: string;
        cloudflareVersion: { id: string | null; tag: string | null };
        clickKernel: { mode: string; canaryCampaigns: string[]; blockedOffers: string[] };
        slo: { clickP95Ms: number; cacheHitPct: number };
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.environment).toBe("prod");
    expect(body.data.cloudflareVersion.id).toBe("ver-test-123");
    expect(body.data.clickKernel).toEqual({ mode: "canary", canaryCampaigns: ["59"], blockedOffers: ["999"] });
    expect(body.data.slo.clickP95Ms).toBe(120);
    expect(body.data.slo.cacheHitPct).toBe(99.5);
  });

  it("POST /api/v1/bundles/:campaignId/publish enforces agent:operate, supports X-Dry-Run, 404 on missing campaign, and writes bundle to KV", async () => {
    const denied = await app.request(
      "/api/v1/bundles/59/publish",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${readToken}`,
          "Idempotency-Key": "idem-pub-deny",
          "X-Actor-Trace": "ops:bot:pub-deny",
        },
      },
      makeEnv(),
    );
    expect(denied.status).toBe(403);

    const missing = await app.request(
      "/api/v1/bundles/99999/publish",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Idempotency-Key": "idem-pub-miss",
          "X-Actor-Trace": "ops:bot:pub-miss",
        },
      },
      makeEnv(),
    );
    expect(missing.status).toBe(404);

    const dry = await app.request(
      "/api/v1/bundles/59/publish",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Idempotency-Key": "idem-pub-dry",
          "X-Actor-Trace": "ops:bot:pub-dry",
          "X-Dry-Run": "true",
        },
      },
      makeEnv(),
    );
    expect(dry.status).toBe(200);
    const dryBody = (await dry.json()) as { data: { dryRun: boolean; campaignId: string; flowCount: number } };
    expect(dryBody.data.dryRun).toBe(true);
    expect(dryBody.data.campaignId).toBe("59");
    expect(dryBody.data.flowCount).toBe(1);

    const pub = await app.request(
      "/api/v1/bundles/59/publish",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Idempotency-Key": "idem-pub-commit",
          "X-Actor-Trace": "ops:bot:pub-commit",
        },
      },
      makeEnv(),
    );
    expect(pub.status).toBe(200);
    const pubBody = (await pub.json()) as {
      ok: boolean;
      data: { dryRun: boolean; campaignId: string; bundleKey: string };
      meta: { revisionId?: string };
    };
    expect(pubBody.ok).toBe(true);
    expect(pubBody.data.dryRun).toBe(false);
    expect(pubBody.data.bundleKey).toContain("bundle:v1:");
    expect(KV.store.has(pubBody.data.bundleKey)).toBe(true);
    expect(pubBody.meta.revisionId).toBeTruthy();
  });
});
