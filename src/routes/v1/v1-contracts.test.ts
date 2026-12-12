// src/routes/v1/v1-contracts.test.ts —— /api/v1/* 三平面最小契约（Capabilities / Analytics / Cost Ingest / Audit）TDD 测试。
import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";

import { app } from "../../app";
import { queryAll, queryOne } from "../../infra/db";
import { createTestD1 } from "../../lib/testing/sqlite-d1";
import { generateApiKey, hashApiKey, SERVICE_API_SCOPES, type ServiceApiScope } from "../../lib/api-key-auth";
import { V1_API_VERSION, V1_CAPABILITIES, V1_TELEMETRY_STAGES } from "../../lib/v1-contracts";
import {
  createDefaultV1Adapters,
  type V1Adapters,
  type V1TelemetryEvent,
  type V1TelemetryPort,
} from "../../lib/v1-ports";
import { createV1Router } from "./index";

async function seedServiceKey(db: D1Database, scope: ServiceApiScope, id = `sk_${scope.replace(":", "_")}`) {
  const { token, keyPrefix } = generateApiKey();
  const keyHash = await hashApiKey(token);
  await db
    .prepare("INSERT INTO service_api_keys (id, name, scope, key_hash, key_prefix, created_by) VALUES (?,?,?,?,?,?)")
    .bind(id, `test-${scope}`, scope, keyHash, keyPrefix, "admin")
    .run();
  return { id, token, keyPrefix };
}

async function seedLegacyOverviewKey(db: D1Database, id = "legacy_overview_1") {
  const { token, keyPrefix } = generateApiKey();
  const keyHash = await hashApiKey(token);
  await db
    .prepare("INSERT INTO external_api_keys (id, name, scope, key_hash, key_prefix, created_by) VALUES (?,?,?,?,?,?)")
    .bind(id, "legacy-overview", "read:overview", keyHash, keyPrefix, "admin")
    .run();
  return { id, token, keyPrefix };
}

function createSpyTelemetryPort() {
  const stages: Array<{ stage: string; durationMs: number; attrs?: Record<string, unknown> }> = [];
  const events: V1TelemetryEvent[] = [];
  const port: V1TelemetryPort = {
    recordStage(stage, durationMs, attrs) {
      stages.push({ stage, durationMs, attrs });
    },
    emitEvent(event) {
      events.push(event);
    },
    toServerTimingHeader() {
      return stages.map((s) => `v1-${s.stage};dur=${s.durationMs.toFixed(1)}`).join(", ");
    },
    getStages() {
      return Object.fromEntries(stages.map((s) => [`${s.stage}_ms`, s.durationMs]));
    },
  };
  return { port, stages, events };
}

describe("GET /api/v1/capabilities", () => {
  it("returns 401 without API key", async () => {
    const db = await createTestD1();
    const res = await app.request("/api/v1/capabilities", {}, { DB: db } as any);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("server-timing") ?? "").toContain("v1-auth;dur=");
  });

  it("returns 200 with agent:read, SSOT manifest fields, Server-Timing and Cache-Control: no-store", async () => {
    const db = await createTestD1();
    const { token } = await seedServiceKey(db, "agent:read");

    const res = await app.request("/api/v1/capabilities", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as any);

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const serverTiming = res.headers.get("server-timing") ?? "";
    expect(serverTiming).toContain("v1-auth;dur=");
    expect(serverTiming).toContain("v1-total;dur=");

    const body: any = await res.json();
    expect(body.ok).toBe(true);
    expect(body.success).toBe(true);
    expect(body.meta.apiVersion).toBe(V1_API_VERSION);
    expect(typeof body.meta.requestId).toBe("string");
    expect(body.data.apiVersion).toBe("v1");
    expect(body.data.scopes).toEqual([...SERVICE_API_SCOPES]);
    expect(body.data.writeHeaders).toEqual(["Idempotency-Key", "X-Dry-Run", "X-Actor-Trace"]);
    expect(body.data.telemetry).toEqual({
      serverTiming: true,
      stages: [...V1_TELEMETRY_STAGES],
    });
    expect(body.data.entities).toEqual(V1_CAPABILITIES.entities);
    expect(body.data.dimensions).toEqual(V1_CAPABILITIES.dimensions);
    expect(body.data.metrics).toEqual(V1_CAPABILITIES.metrics);
    expect(Array.isArray(body.data.endpoints)).toBe(true);
    expect(body.data.endpoints.length).toBeGreaterThanOrEqual(4);
  });

  it("allows read:overview scope on /api/v1/capabilities", async () => {
    const db = await createTestD1();
    const { token } = await seedLegacyOverviewKey(db);

    const res = await app.request("/api/v1/capabilities", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as any);
    expect(res.status).toBe(200);
  });
});

describe("POST /api/v1/analytics/query", () => {
  it("rejects read:overview with 403 and invalid JSON/schema with 400", async () => {
    const db = await createTestD1();
    const overviewKey = await seedServiceKey(db, "read:overview");
    const readKey = await seedServiceKey(db, "agent:read");

    const forbidden = await app.request(
      "/api/v1/analytics/query",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${overviewKey.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ since: "2026-12-01T00:00:00.000Z" }),
      },
      { DB: db } as any,
    );
    expect(forbidden.status).toBe(403);

    const badBody = await app.request(
      "/api/v1/analytics/query",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${readKey.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ since: "not-a-date" }),
      },
      { DB: db } as any,
    );
    expect(badBody.status).toBe(400);
    const errJson: any = await badBody.json();
    expect(errJson.ok).toBe(false);
    expect(errJson.success).toBe(false);
    expect(errJson.error.code).toBe("validation_error");
  });

  it("returns fxComplete=false & safeForAutoOptimize=false with 'fx_incomplete' for USD+EUR missing FX", async () => {
    const db = await createTestD1();
    const { token } = await seedServiceKey(db, "agent:read");

    await db
      .prepare(
        `INSERT INTO conversions
          (conversion_id, click_id, campaign_id, offer_id, status, conversion_type, revenue, payout, currency, revenue_account, payout_account, account_currency, created_at)
         VALUES (?, ?, ?, ?, 'approved', 'sale', ?, ?, ?, ?, ?, 'USD', ?)`,
      )
      .bind("conv-usd-1", "ck-1", "cmp-1", "off-1", 100, 100, "USD", 100, 100, "2026-12-01T10:00:00.000Z")
      .run();
    await db
      .prepare(
        `INSERT INTO conversions
          (conversion_id, click_id, campaign_id, offer_id, status, conversion_type, revenue, payout, currency, revenue_account, payout_account, account_currency, created_at)
         VALUES (?, ?, ?, ?, 'approved', 'sale', ?, ?, ?, ?, ?, 'USD', ?)`,
      )
      .bind("conv-eur-1", "ck-2", "cmp-1", "off-1", 50, 50, "EUR", null, null, "2026-12-01T11:00:00.000Z")
      .run();

    const spy = createSpyTelemetryPort();
    const testApp = new Hono<{ Bindings: any }>();
    testApp.route(
      "/api/v1",
      createV1Router((env) => ({
        ...createDefaultV1Adapters(env),
        telemetry: spy.port,
      })),
    );

    const res = await testApp.request(
      "/api/v1/analytics/query",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          since: "2026-12-01T00:00:00.000Z",
          until: "2026-12-02T00:00:00.000Z",
          dims: ["campaignId", "offerId"],
          maturityLagHours: 0,
        }),
      },
      { DB: db } as any,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("server-timing") ?? "").toContain("v1-query;dur=");
    expect(res.headers.get("server-timing") ?? "").toContain("v1-total;dur=");

    const body: any = await res.json();
    expect(body.ok).toBe(true);
    expect(body.success).toBe(true);
    expect(body.data.dataQuality.fxComplete).toBe(false);
    expect(body.data.dataQuality.unconvertedCount).toBe(1);
    expect(body.data.dataQuality.safeForAutoOptimize).toBe(false);
    expect(body.data.dataQuality.blockReasons).toContain("fx_incomplete");
    expect(body.data.rows).toHaveLength(1);
    expect(body.data.rows[0].values).toEqual(["cmp-1", "off-1"]);
    expect(body.meta.dataAsOf).toBe(body.data.dataQuality.dataAsOf);

    // Telemetry must record stages & never leak bearer token
    expect(spy.events).toHaveLength(1);
    expect(spy.events[0].event).toBe("v1_api_telemetry");
    expect(spy.events[0].route).toBe("/api/v1/analytics/query");
    expect(spy.events[0].meta?.fxComplete).toBe(false);
    expect(spy.events[0].meta?.safeForAutoOptimize).toBe(false);
    expect(JSON.stringify(spy.events)).not.toContain(token);
  });

  it("returns safeForAutoOptimize=true when FX complete, spend mapped, and window mature", async () => {
    const db = await createTestD1();
    const { token } = await seedServiceKey(db, "agent:read");

    await db
      .prepare(
        `INSERT INTO conversions
          (conversion_id, click_id, campaign_id, offer_id, status, conversion_type, revenue, payout, currency, revenue_account, payout_account, account_currency, created_at)
         VALUES (?, ?, ?, ?, 'approved', 'sale', ?, ?, 'USD', ?, ?, 'USD', ?)`,
      )
      .bind("conv-usd-ok", "ck-ok", "cmp-ok", "off-ok", 80, 80, 80, 80, "2026-11-01T10:00:00.000Z")
      .run();

    await db
      .prepare(
        `INSERT INTO zone_account_conv_hourly
          (hour_utc, platform, account_id, campaign_id, source_id, zone_id, clicks, conversions, spend, revenue, currency)
         VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, 'USD')`,
      )
      .bind("2026-11-01T10:00:00.000Z", "propellerads", "acct-1", "cmp-ok", "z-1", 100, 1, 25.5, 80)
      .run();

    const res = await app.request(
      "/api/v1/analytics/query",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          since: "2026-11-01T00:00:00.000Z",
          until: "2026-11-02T00:00:00.000Z",
          campaignId: "cmp-ok",
          maturityLagHours: 24,
        }),
      },
      { DB: db } as any,
    );

    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data.dataQuality.fxComplete).toBe(true);
    expect(body.data.dataQuality.maturityStatus).toBe("mature");
    expect(body.data.dataQuality.costCoverageRatio).toBe(1);
    expect(body.data.dataQuality.safeForAutoOptimize).toBe(true);
    expect(body.data.dataQuality.blockReasons).toEqual([]);
    expect(body.data.summary.revenue).toBe(80);
    expect(body.data.summary.cost).toBe(25.5);
  });
});

describe("POST /api/v1/costs/ingest & GET /api/v1/audit/:agentRunId", () => {
  const basePayload = {
    platform: "propellerads",
    accountId: "acct-A",
    currency: "USD",
    rows: [
      {
        hourUtc: "2026-12-01T08:00:00.000Z",
        externalCampaignId: "ext-cmp-99",
        zoneId: "zone-42",
        spend: 12.5,
        clicks: 200,
        conversions: 2,
        revenue: 30,
      },
      {
        hourUtc: "2026-12-01T08:00:00.000Z",
        externalCampaignId: "ext-unmapped-77",
        zoneId: "zone-99",
        spend: 7.25,
        clicks: 50,
      },
    ],
  };

  it("returns 403 for agent:read and 400 when required write headers are missing", async () => {
    const db = await createTestD1();
    const readKey = await seedServiceKey(db, "agent:read");
    const opKey = await seedServiceKey(db, "agent:operate");

    const forbidden = await app.request(
      "/api/v1/costs/ingest",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${readKey.token}`,
          "content-type": "application/json",
          "Idempotency-Key": "idem-forbid-1",
          "X-Actor-Trace": "ops:bot:run-1",
        },
        body: JSON.stringify(basePayload),
      },
      { DB: db } as any,
    );
    expect(forbidden.status).toBe(403);

    const missingHeaders = await app.request(
      "/api/v1/costs/ingest",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${opKey.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(basePayload),
      },
      { DB: db } as any,
    );
    expect(missingHeaders.status).toBe(400);
    const errBody: any = await missingHeaders.json();
    expect(errBody.ok).toBe(false);
    expect(errBody.success).toBe(false);
    expect(errBody.error.code).toBe("missing_idempotency_key");
  });

  it("supports X-Dry-Run: true without writing any rows to D1", async () => {
    const db = await createTestD1();
    const opKey = await seedServiceKey(db, "agent:operate");
    await db
      .prepare(
        `INSERT INTO external_bindings (id, platform, account_id, entity_type, external_id, internal_id, status)
         VALUES (?, ?, ?, 'campaign', ?, ?, 'active')`,
      )
      .bind("bind-a", "propellerads", "acct-A", "ext-cmp-99", "cmp-internal-A")
      .run();

    const res = await app.request(
      "/api/v1/costs/ingest",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${opKey.token}`,
          "content-type": "application/json",
          "Idempotency-Key": "idem-dry-1",
          "X-Actor-Trace": "ops:bot:dry-run-1",
          "X-Dry-Run": "true",
        },
        body: JSON.stringify(basePayload),
      },
      { DB: db } as any,
    );

    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.ok).toBe(true);
    expect(body.success).toBe(true);
    expect(body.data.dryRun).toBe(true);
    expect(body.data.mappedRows).toBe(1);
    expect(body.data.mappedSpend).toBe(12.5);
    expect(body.data.unmappedRows).toBe(1);
    expect(body.data.unmappedSpend).toBe(7.25);
    expect(body.data.unmappedCampaignIds).toEqual(["ext-unmapped-77"]);
    expect(body.data.wouldUpsertCount).toBe(1);

    const zCount = await queryOne<{ n: number }>(db, "SELECT COUNT(*) AS n FROM zone_account_conv_hourly");
    const revCount = await queryOne<{ n: number }>(db, "SELECT COUNT(*) AS n FROM entity_revisions");
    const idemCount = await queryOne<{ n: number }>(db, "SELECT COUNT(*) AS n FROM api_idempotency_keys");
    expect(Number(zCount?.n ?? 0)).toBe(0);
    expect(Number(revCount?.n ?? 0)).toBe(0);
    expect(Number(idemCount?.n ?? 0)).toBe(0);
  });

  it("isolates two accounts sharing externalCampaignId+zoneId, surfaces unmappedSpend, replays idempotently, rejects payload mismatch with 409, and audits long agentRunId", async () => {
    const db = await createTestD1();
    const opKey = await seedServiceKey(db, "agent:operate");
    const readKey = await seedServiceKey(db, "agent:read");

    // Two distinct accounts sharing the exact same externalCampaignId ("ext-cmp-99") and zoneId ("zone-42")
    await db
      .prepare(
        `INSERT INTO external_bindings (id, platform, account_id, entity_type, external_id, internal_id, status)
         VALUES (?, 'propellerads', ?, 'campaign', 'ext-cmp-99', ?, 'active')`,
      )
      .bind("bind-acct-A", "acct-A", "cmp-A")
      .run();
    await db
      .prepare(
        `INSERT INTO external_bindings (id, platform, account_id, entity_type, external_id, internal_id, status)
         VALUES (?, 'propellerads', ?, 'campaign', 'ext-cmp-99', ?, 'active')`,
      )
      .bind("bind-acct-B", "acct-B", "cmp-B")
      .run();

    const longRunId = `run_${"a".repeat(56)}_01`;
    expect(longRunId.length).toBeGreaterThan(50);

    // 1. Live write for acct-A
    const liveA = await app.request(
      "/api/v1/costs/ingest",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${opKey.token}`,
          "content-type": "application/json",
          "Idempotency-Key": "idem-acct-A-1",
          "X-Actor-Trace": `ops:bot:${longRunId}`,
        },
        body: JSON.stringify(basePayload),
      },
      { DB: db } as any,
    );
    expect(liveA.status).toBe(200);
    expect(liveA.headers.get("server-timing") ?? "").toContain("v1-commit;dur=");
    const bodyA: any = await liveA.json();
    expect(bodyA.ok).toBe(true);
    expect(bodyA.data.dryRun).toBe(false);
    expect(bodyA.data.mappedRows).toBe(1);
    expect(bodyA.data.mappedSpend).toBe(12.5);
    expect(bodyA.data.unmappedRows).toBe(1);
    expect(bodyA.data.unmappedSpend).toBe(7.25);
    expect(bodyA.data.unmappedCampaignIds).toEqual(["ext-unmapped-77"]);
    expect(bodyA.meta.replayed).toBe(false);

    // 2. Live write for acct-B with SAME externalCampaignId and zoneId
    const payloadB = {
      platform: "propellerads",
      accountId: "acct-B",
      currency: "USD",
      rows: [
        {
          hourUtc: "2026-12-01T08:00:00.000Z",
          externalCampaignId: "ext-cmp-99",
          zoneId: "zone-42",
          spend: 44.0,
          clicks: 500,
          conversions: 5,
          revenue: 95,
        },
      ],
    };
    const liveB = await app.request(
      "/api/v1/costs/ingest",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${opKey.token}`,
          "content-type": "application/json",
          "Idempotency-Key": "idem-acct-B-1",
          "X-Actor-Trace": `ops:bot:${longRunId}`,
        },
        body: JSON.stringify(payloadB),
      },
      { DB: db } as any,
    );
    expect(liveB.status).toBe(200);

    // Verify both accounts co-exist cleanly in zone_account_conv_hourly and unmapped row was NOT inserted
    const stored = await queryAll<Record<string, unknown>>(
      db,
      `SELECT account_id, campaign_id, zone_id, spend, clicks, conversions, revenue
       FROM zone_account_conv_hourly ORDER BY account_id ASC`,
    );
    expect(stored).toHaveLength(2);
    expect(stored[0]).toMatchObject({
      account_id: "acct-A",
      campaign_id: "cmp-A",
      zone_id: "zone-42",
      spend: 12.5,
      clicks: 200,
    });
    expect(stored[1]).toMatchObject({
      account_id: "acct-B",
      campaign_id: "cmp-B",
      zone_id: "zone-42",
      spend: 44,
      clicks: 500,
    });

    // 3. Replay same key + same payload -> 200 with meta.replayed = true and NO duplicate revision
    const replayed = await app.request(
      "/api/v1/costs/ingest",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${opKey.token}`,
          "content-type": "application/json",
          "Idempotency-Key": "idem-acct-A-1",
          "X-Actor-Trace": `ops:bot:${longRunId}`,
        },
        body: JSON.stringify(basePayload),
      },
      { DB: db } as any,
    );
    expect(replayed.status).toBe(200);
    const replayBody: any = await replayed.json();
    expect(replayBody.ok).toBe(true);
    expect(replayBody.meta.replayed).toBe(true);
    expect(replayBody.data.mappedSpend).toBe(12.5);

    const revCount = await queryOne<{ n: number }>(db, "SELECT COUNT(*) AS n FROM entity_revisions");
    expect(Number(revCount?.n ?? 0)).toBe(2);

    // 4. Replay same key + different payload -> 409 idempotency_payload_mismatch
    const mismatch = await app.request(
      "/api/v1/costs/ingest",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${opKey.token}`,
          "content-type": "application/json",
          "Idempotency-Key": "idem-acct-A-1",
          "X-Actor-Trace": `ops:bot:${longRunId}`,
        },
        body: JSON.stringify({
          ...basePayload,
          rows: [{ ...basePayload.rows[0], spend: 999 }],
        }),
      },
      { DB: db } as any,
    );
    expect(mismatch.status).toBe(409);
    const mismatchBody: any = await mismatch.json();
    expect(mismatchBody.ok).toBe(false);
    expect(mismatchBody.success).toBe(false);
    expect(mismatchBody.error.code).toBe("idempotency_payload_mismatch");

    // 5. GET /api/v1/audit/:agentRunId returns revisions matching the >50-char agentRunId
    const auditRes = await app.request(
      `/api/v1/audit/${longRunId}`,
      { headers: { authorization: `Bearer ${readKey.token}` } },
      { DB: db } as any,
    );
    expect(auditRes.status).toBe(200);
    expect(auditRes.headers.get("cache-control")).toContain("no-store");
    expect(auditRes.headers.get("server-timing") ?? "").toContain("v1-total;dur=");
    const auditBody: any = await auditRes.json();
    expect(auditBody.ok).toBe(true);
    expect(auditBody.success).toBe(true);
    expect(auditBody.data.agentRunId).toBe(longRunId);
    expect(auditBody.data.revisions).toHaveLength(2);
    expect(auditBody.data.revisions.map((r: any) => r.entityId).sort()).toEqual([
      "propellerads:acct-A",
      "propellerads:acct-B",
    ]);
    expect(auditBody.data.revisions[0].actorTrace).toBe(`ops:bot:${longRunId}`);
  });
});

describe("Ports & Adapters decoupling via createV1Router", () => {
  it("injects custom V1TelemetryPort & domain ports cleanly", async () => {
    const db = await createTestD1();
    const readKey = await seedServiceKey(db, "agent:read");
    const spy = createSpyTelemetryPort();
    const listByAgentRunId = vi.fn().mockResolvedValue([
      {
        id: "rev-mock-1",
        entityType: "cost_ingest",
        entityId: "propellerads:acct-mock",
        action: "ingest_costs",
        before: null,
        after: { mappedRows: 3 },
        actorTrace: "ops:agent:run-mock",
        idempotencyKey: "idem-mock",
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ]);

    const router = createV1Router((env): V1Adapters => {
      const defaults = createDefaultV1Adapters(env);
      return {
        ...defaults,
        telemetry: spy.port,
        audit: { listByAgentRunId },
      };
    });

    const isolatedApp = new Hono<{ Bindings: any }>();
    isolatedApp.route("/api/v1", router);

    const res = await isolatedApp.request(
      "/api/v1/audit/run-mock",
      { headers: { authorization: `Bearer ${readKey.token}` } },
      { DB: db } as any,
    );

    expect(res.status).toBe(200);
    expect(listByAgentRunId).toHaveBeenCalledWith("run-mock", expect.any(Number));
    const body: any = await res.json();
    expect(body.data.revisions[0].id).toBe("rev-mock-1");
    expect(spy.stages.some((s) => s.stage === "query")).toBe(true);
    expect(spy.stages.some((s) => s.stage === "total")).toBe(true);
    expect(spy.events).toHaveLength(1);
    expect(spy.events[0].route).toBe("/api/v1/audit/:agentRunId");
    expect(spy.events[0].status).toBe(200);
  });

  it("keeps GET /api/v1/overview backward compatible after mounting /api/v1", async () => {
    const db = await createTestD1();
    const { token } = await seedLegacyOverviewKey(db);

    const res = await app.request("/api/v1/overview", { headers: { authorization: `Bearer ${token}` } }, {
      DB: db,
    } as any);
    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.ok).toBe(true);
    expect(body.scope).toBe("read:overview");
    expect(body.summary).toBeDefined();
  });
});
