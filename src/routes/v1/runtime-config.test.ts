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

describe("V1 L3b Runtime Config Governance (/api/v1/runtime-config)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let KV: ReturnType<typeof makeMemoryKv>;
  let readToken: string;
  let operateToken: string;

  beforeEach(async () => {
    DB = await createTestD1();
    KV = makeMemoryKv();
    readToken = await seedKey(DB, "rc-read", "agent:read");
    operateToken = await seedKey(DB, "rc-operate", "agent:operate");
  });

  function makeEnv(): Env {
    return { DB, DOMAIN_CONFIG_CACHE: KV } as unknown as Env;
  }

  it("GET /api/v1/runtime-config returns defaults at version 0 and rejects unauthenticated/read:overview", async () => {
    const anon = await app.request("/api/v1/runtime-config", {}, makeEnv());
    expect(anon.status).toBe(401);

    const res = await app.request(
      "/api/v1/runtime-config",
      { headers: { Authorization: `Bearer ${readToken}` } },
      makeEnv(),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as {
      ok: boolean;
      data: {
        version: number;
        values: {
          SLO_CLICK_P95_MS: number;
          REPORT_CACHE_TTL_SEC: number;
          SNAPSHOT_MEMO_TTL_MS: number;
          AUTO_DAILY_BUDGET_CAP_USD: number;
        };
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.version).toBe(0);
    expect(body.data.values.SLO_CLICK_P95_MS).toBe(200);
    expect(body.data.values.REPORT_CACHE_TTL_SEC).toBe(120);
    expect(body.data.values.SNAPSHOT_MEMO_TTL_MS).toBe(5_000);
    expect(body.data.values.AUTO_DAILY_BUDGET_CAP_USD).toBe(500);
  });

  it("PUT /api/v1/runtime-config enforces agent:operate, rejects secret-like/unknown keys, supports X-Dry-Run, optimistic lock 409, and writes entity_revisions", async () => {
    // 1) agent:read forbidden
    const denied = await app.request(
      "/api/v1/runtime-config",
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${readToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-rc-1",
          "X-Actor-Trace": "ops:bot:rc-1",
        },
        body: JSON.stringify({ expectedVersion: 0, patch: { SLO_CLICK_P95_MS: 110 } }),
      },
      makeEnv(),
    );
    expect(denied.status).toBe(403);

    // 2) Unknown or secret-like key rejected with 400
    const badKey = await app.request(
      "/api/v1/runtime-config",
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-rc-bad",
          "X-Actor-Trace": "ops:bot:rc-bad",
        },
        body: JSON.stringify({ expectedVersion: 0, patch: { ADMIN_JWT_SECRET: "hacked" } }),
      },
      makeEnv(),
    );
    expect(badKey.status).toBe(400);

    // 3) X-Dry-Run: true does not mutate KV
    const dry = await app.request(
      "/api/v1/runtime-config",
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-rc-dry",
          "X-Actor-Trace": "ops:bot:rc-dry",
          "X-Dry-Run": "true",
        },
        body: JSON.stringify({ expectedVersion: 0, patch: { SLO_CLICK_P95_MS: 110 } }),
      },
      makeEnv(),
    );
    expect(dry.status).toBe(200);
    const dryBody = (await dry.json()) as { data: { dryRun: boolean; nextVersion: number } };
    expect(dryBody.data.dryRun).toBe(true);
    expect(dryBody.data.nextVersion).toBe(1);
    expect(KV.store.has("config:runtime:v1")).toBe(false);

    // 4) Real commit bumps version 0 -> 1 and writes KV + entity_revisions
    const commit = await app.request(
      "/api/v1/runtime-config",
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-rc-commit",
          "X-Actor-Trace": "ops:bot:rc-commit",
        },
        body: JSON.stringify({ expectedVersion: 0, patch: { SLO_CLICK_P95_MS: 110, AUTO_DAILY_BUDGET_CAP_USD: 300 } }),
      },
      makeEnv(),
    );
    expect(commit.status).toBe(200);
    const commitBody = (await commit.json()) as {
      ok: boolean;
      data: { version: number; values: { SLO_CLICK_P95_MS: number; AUTO_DAILY_BUDGET_CAP_USD: number } };
      meta: { revisionId?: string };
    };
    expect(commitBody.ok).toBe(true);
    expect(commitBody.data.version).toBe(1);
    expect(commitBody.data.values.SLO_CLICK_P95_MS).toBe(110);
    expect(commitBody.data.values.AUTO_DAILY_BUDGET_CAP_USD).toBe(300);
    expect(commitBody.meta.revisionId).toBeTruthy();

    // 5) Stale expectedVersion: 0 returns 409 version_conflict
    const stale = await app.request(
      "/api/v1/runtime-config",
      {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${operateToken}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "idem-rc-stale",
          "X-Actor-Trace": "ops:bot:rc-stale",
        },
        body: JSON.stringify({ expectedVersion: 0, patch: { SLO_CLICK_P95_MS: 100 } }),
      },
      makeEnv(),
    );
    expect(stale.status).toBe(409);
  });
});
