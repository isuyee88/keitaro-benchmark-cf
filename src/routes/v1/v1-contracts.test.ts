// src/routes/v1/v1-contracts.test.ts —— /api/v1/* 三平面最小契约（Capabilities / Analytics / Cost Ingest / Audit）TDD 测试。
import { describe, it, expect, vi } from "vitest";
import { Hono } from "hono";

import { isUnifiedClickId } from "../../../shared/click-id";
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
  it("returns 401 unified V1 error envelope + emits v1_api_telemetry without leaking token", async () => {
    const db = await createTestD1();
    const spy = createSpyTelemetryPort();
    const testApp = new Hono<{ Bindings: any }>();
    testApp.route(
      "/api/v1",
      createV1Router((env) => ({
        ...createDefaultV1Adapters(env),
        telemetry: spy.port,
      })),
    );

    const badToken = "trk_live_super_secret_invalid_token_value";
    const res = await testApp.request("/api/v1/capabilities", { headers: { authorization: `Bearer ${badToken}` } }, {
      DB: db,
    } as any);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toContain("no-store");
    expect(res.headers.get("server-timing") ?? "").toContain("v1-auth;dur=");
    expect(res.headers.get("server-timing") ?? "").toContain("v1-total;dur=");

    const body: any = await res.json();
    expect(body).toEqual({
      ok: false,
      success: false,
      error: {
        code: "unauthorized",
        message: "unauthorized",
        retryable: false,
      },
    });
    expect(spy.events).toHaveLength(1);
    expect(spy.events[0].event).toBe("v1_api_telemetry");
    expect(spy.events[0].route).toBe("/api/v1/capabilities");
    expect(spy.events[0].status).toBe(401);
    expect(spy.events[0].scope).toBe("anonymous");
    expect(JSON.stringify(spy.events)).not.toContain(badToken);
    expect(JSON.stringify(body)).not.toContain(badToken);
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

  it("forces fxComplete=false & safeForAutoOptimize=false when zone_account_conv_hourly has foreign-currency spend", async () => {
    const db = await createTestD1();
    const { token } = await seedServiceKey(db, "agent:read");

    await db
      .prepare(
        `INSERT INTO conversions
          (conversion_id, click_id, campaign_id, offer_id, status, conversion_type, revenue, payout, currency, revenue_account, payout_account, account_currency, created_at)
         VALUES (?, ?, ?, ?, 'approved', 'sale', ?, ?, 'USD', ?, ?, 'USD', ?)`,
      )
      .bind("conv-usd-fx", "ck-fx", "cmp-fx", "off-fx", 120, 120, 120, 120, "2026-11-01T10:00:00.000Z")
      .run();

    await db
      .prepare(
        `INSERT INTO zone_account_conv_hourly
          (hour_utc, platform, account_id, campaign_id, source_id, zone_id, clicks, conversions, spend, revenue, currency)
         VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, 'EUR')`,
      )
      .bind("2026-11-01T10:00:00.000Z", "propellerads", "acct-eur", "cmp-fx", "z-eur", 100, 1, 30, 120)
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
          campaignId: "cmp-fx",
          maturityLagHours: 0,
        }),
      },
      { DB: db } as any,
    );

    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.data.dataQuality.fxComplete).toBe(false);
    expect(body.data.dataQuality.unconvertedCount).toBe(1);
    expect(body.data.dataQuality.safeForAutoOptimize).toBe(false);
    expect(body.data.dataQuality.blockReasons).toContain("fx_incomplete");
  });

  it("excludes rejected row with conversion_type='sale' symmetrically from summary and grouped rows when runtime settings absent", async () => {
    const db = await createTestD1();
    const { token } = await seedServiceKey(db, "agent:read");

    await db
      .prepare(
        `INSERT INTO conversions
          (conversion_id, click_id, campaign_id, offer_id, status, conversion_type, revenue, payout, currency, revenue_account, payout_account, account_currency, created_at)
         VALUES (?, ?, ?, ?, 'approved', 'sale', ?, ?, 'USD', ?, ?, 'USD', ?)`,
      )
      .bind("conv-app", "ck-a", "cmp-sym", "off-sym", 50, 50, 50, 50, "2026-11-05T10:00:00.000Z")
      .run();
    await db
      .prepare(
        `INSERT INTO conversions
          (conversion_id, click_id, campaign_id, offer_id, status, conversion_type, revenue, payout, currency, revenue_account, payout_account, account_currency, created_at)
         VALUES (?, ?, ?, ?, 'rejected', 'sale', ?, ?, 'USD', ?, ?, 'USD', ?)`,
      )
      .bind("conv-rej-sale", "ck-r", "cmp-sym", "off-sym", 999, 999, 999, 999, "2026-11-05T11:00:00.000Z")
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
          since: "2026-11-05T00:00:00.000Z",
          until: "2026-11-06T00:00:00.000Z",
          campaignId: "cmp-sym",
          dims: ["campaignId", "campaignId"],
          maturityLagHours: 0,
        }),
      },
      { DB: db } as any,
    );

    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.data.summary.conversions).toBe(1);
    expect(body.data.summary.rejected).toBe(1);
    expect(body.data.summary.revenue).toBe(50);
    expect(body.data.rows).toHaveLength(1);
    expect(body.data.rows[0].values).toEqual(["cmp-sym"]);
    expect(body.data.rows[0].conversions).toBe(1);
    expect(body.data.rows[0].revenue).toBe(50);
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

  it("returns 403 unified V1 error envelope + telemetry for agent:read, 400 when write headers missing, and 400 on non-hour hourUtc", async () => {
    const db = await createTestD1();
    const readKey = await seedServiceKey(db, "agent:read");
    const opKey = await seedServiceKey(db, "agent:operate");
    const spy = createSpyTelemetryPort();
    const testApp = new Hono<{ Bindings: any }>();
    testApp.route(
      "/api/v1",
      createV1Router((env) => ({
        ...createDefaultV1Adapters(env),
        telemetry: spy.port,
      })),
    );

    const forbidden = await testApp.request(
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
    expect(forbidden.headers.get("cache-control")).toContain("no-store");
    expect(forbidden.headers.get("server-timing") ?? "").toContain("v1-auth;dur=");
    const forbidBody: any = await forbidden.json();
    expect(forbidBody).toEqual({
      ok: false,
      success: false,
      error: {
        code: "forbidden",
        message: "forbidden",
        retryable: false,
      },
    });
    expect(spy.events).toHaveLength(1);
    expect(spy.events[0].route).toBe("/api/v1/costs/ingest");
    expect(spy.events[0].status).toBe(403);
    expect(JSON.stringify(spy.events)).not.toContain(readKey.token);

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

    const nonHour = await app.request(
      "/api/v1/costs/ingest",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${opKey.token}`,
          "content-type": "application/json",
          "Idempotency-Key": "idem-non-hour-1",
          "X-Actor-Trace": "ops:bot:run-non-hour",
        },
        body: JSON.stringify({
          ...basePayload,
          rows: [{ ...basePayload.rows[0], hourUtc: "2026-12-01T08:37:12Z" }],
        }),
      },
      { DB: db } as any,
    );
    expect(nonHour.status).toBe(400);
    const nonHourBody: any = await nonHour.json();
    expect(nonHourBody.ok).toBe(false);
    expect(nonHourBody.success).toBe(false);
    expect(nonHourBody.error.code).toBe("validation_error");
  });

  it("merges duplicate (hourUtc, externalCampaignId, zoneId) rows in one batch 1:1 in DB, audit, and response", async () => {
    const db = await createTestD1();
    const opKey = await seedServiceKey(db, "agent:operate");
    await db
      .prepare(
        `INSERT INTO external_bindings (id, platform, account_id, entity_type, external_id, internal_id, status)
         VALUES (?, 'propellerads', 'acct-dup', 'campaign', 'ext-dup', 'cmp-dup', 'active')`,
      )
      .bind("bind-dup")
      .run();

    const dupPayload = {
      platform: "propellerads",
      accountId: "acct-dup",
      currency: "USD",
      rows: [
        {
          hourUtc: "2026-12-01T08:00:00Z",
          externalCampaignId: "ext-dup",
          zoneId: "zone-7",
          spend: 10.25,
          clicks: 120,
          conversions: 1,
          revenue: 15.5,
        },
        {
          hourUtc: "2026-12-01T08:00:00.000Z",
          externalCampaignId: "ext-dup",
          zoneId: "zone-7",
          spend: 4.75,
          clicks: 80,
          conversions: 2,
          revenue: 24.5,
        },
      ],
    };

    const res = await app.request(
      "/api/v1/costs/ingest",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${opKey.token}`,
          "content-type": "application/json",
          "Idempotency-Key": "idem-dup-1",
          "X-Actor-Trace": "ops:bot:run-dup-1",
        },
        body: JSON.stringify(dupPayload),
      },
      { DB: db } as any,
    );

    expect(res.status).toBe(200);
    const body: any = await res.json();
    expect(body.data.mappedRows).toBe(1);
    expect(body.data.wouldUpsertCount).toBe(1);
    expect(body.data.mappedSpend).toBe(15);

    const dbRows = await queryAll<Record<string, unknown>>(
      db,
      `SELECT hour_utc, campaign_id, zone_id, spend, clicks, conversions, revenue
       FROM zone_account_conv_hourly WHERE account_id = 'acct-dup'`,
    );
    expect(dbRows).toHaveLength(1);
    expect(dbRows[0]).toMatchObject({
      hour_utc: "2026-12-01T08:00:00.000Z",
      campaign_id: "cmp-dup",
      zone_id: "zone-7",
      spend: 15,
      clicks: 200,
      conversions: 3,
      revenue: 40,
    });

    const rev = await queryOne<{ after_json: string }>(
      db,
      `SELECT after_json FROM entity_revisions WHERE entity_id = 'propellerads:acct-dup'`,
    );
    expect(JSON.parse(rev?.after_json ?? "{}")).toMatchObject({
      mappedRows: 1,
      mappedSpend: 15,
      campaignIds: ["cmp-dup"],
    });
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

  it("executes POST /api/v1/costs/ingest solely through mocked V1CostIngestPort.ingestIdempotent without touching DB write tables", async () => {
    const db = await createTestD1();
    const opKey = await seedServiceKey(db, "agent:operate");
    const spy = createSpyTelemetryPort();
    const ingestIdempotent = vi.fn().mockImplementation(async ({ onPlanComplete }) => {
      onPlanComplete?.(1.2);
      return {
        kind: "committed",
        statusCode: 200,
        body: {
          dryRun: false,
          mappedRows: 2,
          mappedSpend: 19.5,
          unmappedRows: 0,
          unmappedSpend: 0,
          unmappedCampaignIds: [],
          wouldUpsertCount: 2,
        },
        revisionIds: ["rev-mock-cost"],
        replayed: false,
      };
    });

    const router = createV1Router((env): V1Adapters => ({
      ...createDefaultV1Adapters(env),
      telemetry: spy.port,
      costIngest: {
        lookupCampaignBindings: vi.fn(),
        buildZoneUpsertStatements: vi.fn(),
        ingestIdempotent,
      },
    }));

    const isolatedApp = new Hono<{ Bindings: any }>();
    isolatedApp.route("/api/v1", router);

    const res = await isolatedApp.request(
      "/api/v1/costs/ingest",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${opKey.token}`,
          "content-type": "application/json",
          "Idempotency-Key": "idem-mock-port-1",
          "X-Actor-Trace": "ops:bot:run-mock-port",
        },
        body: JSON.stringify({
          platform: "propellerads",
          accountId: "acct-mock",
          currency: "USD",
          rows: [
            {
              hourUtc: "2026-12-01T08:00:00.000Z",
              externalCampaignId: "ext-1",
              spend: 19.5,
            },
          ],
        }),
      },
      { DB: db } as any,
    );

    expect(res.status).toBe(200);
    expect(ingestIdempotent).toHaveBeenCalledTimes(1);
    const body: any = await res.json();
    expect(body.data.mappedSpend).toBe(19.5);
    expect(spy.stages.some((s) => s.stage === "plan")).toBe(true);
    expect(spy.stages.some((s) => s.stage === "commit")).toBe(true);
    const zCount = await queryOne<{ n: number }>(db, "SELECT COUNT(*) AS n FROM zone_account_conv_hourly");
    expect(Number(zCount?.n ?? 0)).toBe(0);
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

describe("POST /api/v1/events/emdash-go", () => {
  const validPayload = {
    siteKey: "em-isuyee",
    offerSlug: "surfshark-vpn",
    targetUrl: "https://partner.example.com/offer?aff=42&subid={click_id}&sub1=existing_s1",
    placement: "hero_cta",
    emdashPostId: "post-123",
    abExp: "exp-2026-q4",
    abArm: "emdash_landing" as const,
    subIds: {
      sub1: "zone-should-not-overwrite",
      sub2: "creative-A",
      sub3: "article-top",
    },
    visitor: {
      country: "US",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36",
      referrer: "https://em.isuyee.com/guides/best-vpn",
    },
  };

  it("returns 401 with anti-mixup headers and Server-Timing when token is missing or invalid", async () => {
    const db = await createTestD1();
    const badToken = "trk_live_emdash_invalid_token_value";
    const cases: Array<{ label: string; headers: Record<string, string> }> = [
      { label: "missing token", headers: { "content-type": "application/json" } },
      {
        label: "invalid token",
        headers: {
          authorization: `Bearer ${badToken}`,
          "content-type": "application/json",
        },
      },
    ];

    for (const c of cases) {
      const res = await app.request(
        "/api/v1/events/emdash-go",
        {
          method: "POST",
          headers: c.headers,
          body: JSON.stringify(validPayload),
        },
        { DB: db } as any,
      );
      expect(res.status, c.label).toBe(401);
      expect(res.headers.get("cache-control"), c.label).toBe("private, no-store, max-age=0");
      expect(res.headers.get("vary"), c.label).toBe("Cookie, Accept-Encoding");
      const st = res.headers.get("server-timing") ?? "";
      expect(st, c.label).toContain("v1-auth;dur=");
      expect(st, c.label).toContain("v1-total;dur=");
      const body: any = await res.json();
      expect(body).toEqual({
        ok: false,
        success: false,
        error: {
          code: "unauthorized",
          message: "unauthorized",
          retryable: false,
        },
      });
      expect(JSON.stringify(body)).not.toContain(badToken);
    }
  });

  it("rejects agent:read and agent:operate with 403 unified V1 error envelope + v1_api_telemetry + anti-mixup headers", async () => {
    const db = await createTestD1();
    const readKey = await seedServiceKey(db, "agent:read");
    const opKey = await seedServiceKey(db, "agent:operate");
    const spy = createSpyTelemetryPort();
    const testApp = new Hono<{ Bindings: any }>();
    testApp.route(
      "/api/v1",
      createV1Router((env) => ({
        ...createDefaultV1Adapters(env),
        telemetry: spy.port,
      })),
    );

    for (const [scope, token] of [
      ["agent:read", readKey.token],
      ["agent:operate", opKey.token],
    ] as const) {
      const res = await testApp.request(
        "/api/v1/events/emdash-go",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(validPayload),
        },
        { DB: db } as any,
      );
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("private, no-store, max-age=0");
      expect(res.headers.get("vary")).toBe("Cookie, Accept-Encoding");
      const st = res.headers.get("server-timing") ?? "";
      expect(st).toContain("v1-auth;dur=");
      expect(st).toContain("v1-total;dur=");
      const body: any = await res.json();
      expect(body).toEqual({
        ok: false,
        success: false,
        error: {
          code: "forbidden",
          message: "forbidden",
          retryable: false,
        },
      });
      expect(JSON.stringify(body)).not.toContain(token);
      expect(spy.events[spy.events.length - 1]).toMatchObject({
        event: "v1_api_telemetry",
        route: "/api/v1/events/emdash-go",
        status: 403,
      });
      void scope;
    }
    expect(spy.events).toHaveLength(2);
  });

  it("returns 400 invalid_json with anti-mixup headers and Server-Timing on malformed JSON body", async () => {
    const db = await createTestD1();
    const bridgeKey = await seedServiceKey(db, "emdash:bridge");

    const res = await app.request(
      "/api/v1/events/emdash-go",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridgeKey.token}`,
          "content-type": "application/json",
        },
        body: "{not-valid-json",
      },
      { DB: db } as any,
    );

    expect(res.status).toBe(400);
    expect(res.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(res.headers.get("vary")).toBe("Cookie, Accept-Encoding");
    const st = res.headers.get("server-timing") ?? "";
    expect(st).toContain("v1-auth;dur=");
    expect(st).toContain("v1-validate;dur=");
    expect(st).toContain("v1-total;dur=");
    const err: any = await res.json();
    expect(err.ok).toBe(false);
    expect(err.success).toBe(false);
    expect(err.error.code).toBe("invalid_json");
  });

  it("rejects non-https, credentialed, localhost/trailing-dot, internal TLD, authority-macro, loopback, link-local, private-IP targetUrl and invalid incomingClickId with 400 validation_error", async () => {
    const db = await createTestD1();
    const bridgeKey = await seedServiceKey(db, "emdash:bridge");

    const badUrls = [
      "http://partner.example.com/offer?subid={click_id}",
      "https://user:pass@partner.example.com/offer",
      "https://localhost/steal",
      "https://localhost./steal",
      "https://sub.localhost/steal",
      "https://sub.localhost./steal",
      "https://printer.local/steal",
      "https://metadata.google.internal/steal",
      "https://1.0.0.127.in-addr.arpa/steal",
      "https://{click_id}.example.com/offer",
      "https://%7Bclick_id%7D.example.com/offer",
      "https://example.com@{click_id}/offer",
      "https://127.0.0.1/steal",
      "https://169.254.169.254/latest/meta-data",
      "https://10.0.0.1/internal",
      "https://172.16.5.1/internal",
      "https://192.168.1.10/internal",
      "https://[::1]/steal",
      "javascript:alert(1)",
    ];

    for (const badUrl of badUrls) {
      const res = await app.request(
        "/api/v1/events/emdash-go",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${bridgeKey.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ ...validPayload, targetUrl: badUrl }),
        },
        { DB: db } as any,
      );
      expect(res.status, `expected 400 for ${badUrl}`).toBe(400);
      expect(res.headers.get("cache-control")).toBe("private, no-store, max-age=0");
      expect(res.headers.get("vary")).toBe("Cookie, Accept-Encoding");
      const st = res.headers.get("server-timing") ?? "";
      expect(st).toContain("v1-auth;dur=");
      expect(st).toContain("v1-validate;dur=");
      expect(st).toContain("v1-total;dur=");
      const err: any = await res.json();
      expect(err.ok).toBe(false);
      expect(err.success).toBe(false);
      expect(err.error.code).toBe("validation_error");
    }

    const badClickIdRes = await app.request(
      "/api/v1/events/emdash-go",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridgeKey.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...validPayload, incomingClickId: "not-a-valid-click-id" }),
      },
      { DB: db } as any,
    );
    expect(badClickIdRes.status).toBe(400);
    expect(badClickIdRes.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(badClickIdRes.headers.get("vary")).toBe("Cookie, Accept-Encoding");
    const badClickIdSt = badClickIdRes.headers.get("server-timing") ?? "";
    expect(badClickIdSt).toContain("v1-auth;dur=");
    expect(badClickIdSt).toContain("v1-validate;dur=");
    expect(badClickIdSt).toContain("v1-total;dur=");
    const badClickIdErr: any = await badClickIdRes.json();
    expect(badClickIdErr.ok).toBe(false);
    expect(badClickIdErr.success).toBe(false);
    expect(badClickIdErr.error.code).toBe("validation_error");
  });

  it("issues distinct clickIds and 1:1 redirectUrls for 2 concurrent visitors, sets anti-mixup headers, schedules DO attribution via defer, and aligns CLICK_AE abExp/abArm", async () => {
    const db = await createTestD1();
    const bridgeKey = await seedServiceKey(db, "emdash:bridge");

    const aePoints: any[] = [];
    const writeDataPoint = vi.fn((point: any) => {
      aePoints.push(point);
    });
    const putAttribution = vi.fn().mockResolvedValue("captured");
    const clickContextDo = {
      idFromName: vi.fn((name: string) => ({ name })),
      get: vi.fn(() => ({ putAttribution })),
    };

    const deferredTasks: Promise<unknown>[] = [];
    const executionCtx = {
      waitUntil: (p: Promise<unknown>) => {
        deferredTasks.push(p);
      },
      passThroughOnException: () => {},
    } as unknown as ExecutionContext;

    const env = {
      DB: db,
      CLICK_AE: { writeDataPoint },
      CLICK_CONTEXT_DO: clickContextDo,
    } as any;

    const visitorAPayload = {
      ...validPayload,
      targetUrl: "https://partner.example.com/offer?aff=42&subid=%7Bclick_id%7D&sub1=keep_a",
      subIds: { sub1: "override_ignored", sub2: "zone-A", sub3: "crea-A" },
      visitor: {
        country: "US",
        userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604.1",
        referrer: "https://em.isuyee.com/a",
      },
    };
    const visitorBPayload = {
      ...validPayload,
      offerSlug: "nord-vpn",
      targetUrl: "https://partner.example.com/offer?aff=99&clickid={CLICKID}",
      abExp: "exp-2026-q4",
      abArm: "direct_302" as const,
      subIds: { sub1: "zone-B", sub2: "crea-B" },
      visitor: {
        country: "DE",
        userAgent: "Mozilla/5.0 (Windows NT 10.0) Firefox/130.0",
        referrer: "https://em.isuyee.com/b",
      },
    };

    const [resA, resB] = await Promise.all([
      app.request(
        "/api/v1/events/emdash-go",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${bridgeKey.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(visitorAPayload),
        },
        env,
        executionCtx,
      ),
      app.request(
        "/api/v1/events/emdash-go",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${bridgeKey.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(visitorBPayload),
        },
        env,
        executionCtx,
      ),
    ]);

    expect(resA.status).toBe(200);
    expect(resB.status).toBe(200);
    for (const res of [resA, resB]) {
      expect(res.headers.get("cache-control")).toBe("private, no-store, max-age=0");
      expect(res.headers.get("vary")).toBe("Cookie, Accept-Encoding");
      const st = res.headers.get("server-timing") ?? "";
      expect(st).toContain("v1-auth;dur=");
      expect(st).toContain("v1-validate;dur=");
      expect(st).toContain("v1-commit;dur=");
      expect(st).toContain("v1-total;dur=");
    }

    const bodyA: any = await resA.json();
    const bodyB: any = await resB.json();
    expect(bodyA.ok).toBe(true);
    expect(bodyB.ok).toBe(true);
    expect(bodyA.data.clickId).toBeTruthy();
    expect(bodyB.data.clickId).toBeTruthy();
    expect(bodyA.data.clickId).toHaveLength(30);
    expect(bodyB.data.clickId).toHaveLength(30);
    expect(isUnifiedClickId(bodyA.data.clickId)).toBe(true);
    expect(isUnifiedClickId(bodyB.data.clickId)).toBe(true);
    expect(bodyA.data.clickId).not.toBe(bodyB.data.clickId);

    const urlA = new URL(bodyA.data.redirectUrl);
    expect(urlA.searchParams.get("subid")).toBe(bodyA.data.clickId);
    expect(urlA.searchParams.get("sub1")).toBe("keep_a"); // existing param NOT overwritten
    expect(urlA.searchParams.get("sub2")).toBe("zone-A");
    expect(urlA.searchParams.get("sub3")).toBe("crea-A");

    const urlB = new URL(bodyB.data.redirectUrl);
    expect(urlB.searchParams.get("clickid")).toBe(bodyB.data.clickId);
    expect(urlB.searchParams.get("sub1")).toBe("zone-B");
    expect(urlB.searchParams.get("sub2")).toBe("crea-B");

    expect(bodyA.data.campaignId).toBe("emdash:em-isuyee");
    expect(bodyA.data.offerId).toBe("surfshark-vpn");
    expect(bodyA.data.channel).toBe("referral");
    expect(bodyA.data.searchEngine).toBeNull();
    expect(bodyA.data.sourceId).toBe("emdash_referral");
    expect(bodyA.data.attributionScheduled).toBe(true);
    expect(bodyA.data.telemetryScheduled).toBe(true);

    // Wait for deferred DO attribution tasks
    await Promise.all(deferredTasks);
    expect(putAttribution).toHaveBeenCalledTimes(2);
    const attrClickIds = putAttribution.mock.calls.map((call) => call[0].clickId).sort();
    expect(attrClickIds).toEqual([bodyA.data.clickId, bodyB.data.clickId].sort());

    // Verify CLICK_AE alignment: blobs[0]=clickId, blobs[3]=landingId, blobs[4]=sourceId, blobs[16]=sub_id_4(abExp), blobs[17]=sub_id_5(abArm)
    expect(writeDataPoint).toHaveBeenCalledTimes(2);
    const pointA = aePoints.find((p) => p.blobs[0] === bodyA.data.clickId);
    const pointB = aePoints.find((p) => p.blobs[0] === bodyB.data.clickId);
    expect(pointA).toBeDefined();
    expect(pointB).toBeDefined();
    expect(pointA.indexes).toEqual(["emdash:em-isuyee"]);
    expect(pointA.blobs[1]).toBe("surfshark-vpn");
    expect(pointA.blobs[3]).toBe("post-123");
    expect(pointA.blobs[4]).toBe("emdash_referral");
    expect(pointA.blobs[16]).toBe("exp-2026-q4");
    expect(pointA.blobs[17]).toBe("emdash_landing");

    expect(pointB.blobs[1]).toBe("nord-vpn");
    expect(pointB.blobs[16]).toBe("exp-2026-q4");
    expect(pointB.blobs[17]).toBe("direct_302");
  });

  it("preserves incomingClickId verbatim without inventing a duplicate and leaves existing query params intact when no macro is present", async () => {
    const db = await createTestD1();
    const bridgeKey = await seedServiceKey(db, "emdash:bridge");
    const aePoints: any[] = [];

    const incomingClickId = "11111111-2222-4333-8444-555555555555";
    const res = await app.request(
      "/api/v1/events/emdash-go",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridgeKey.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          siteKey: "em-isuyee",
          offerSlug: "offer-no-macro",
          targetUrl: "https://partner.example.com/lp?subid=preset_partner_val&foo=bar",
          incomingClickId,
          campaignId: "cmp-explicit-1",
          offerId: "off-explicit-9",
          sourceId: "paid_push",
          subIds: { sub1: "z1", sub4: "fallback_s4", sub5: "fallback_s5" },
        }),
      },
      { DB: db, CLICK_AE: { writeDataPoint: (p: any) => aePoints.push(p) } } as any,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store, max-age=0");
    expect(res.headers.get("vary")).toBe("Cookie, Accept-Encoding");
    const st = res.headers.get("server-timing") ?? "";
    expect(st).toContain("v1-auth;dur=");
    expect(st).toContain("v1-validate;dur=");
    expect(st).toContain("v1-commit;dur=");
    expect(st).toContain("v1-total;dur=");
    const body: any = await res.json();
    expect(body.data.clickId).toBe(incomingClickId);
    expect(body.data.campaignId).toBe("cmp-explicit-1");
    expect(body.data.offerId).toBe("off-explicit-9");
    expect(body.data.sourceId).toBe("paid_push");
    expect(body.data.attributionScheduled).toBe(false);
    expect(body.data.telemetryScheduled).toBe(true);

    const outUrl = new URL(body.data.redirectUrl);
    // No clickId placeholder present -> must NOT clobber existing subid query param
    expect(outUrl.searchParams.get("subid")).toBe("preset_partner_val");
    expect(outUrl.searchParams.get("foo")).toBe("bar");
    expect(outUrl.searchParams.get("sub1")).toBe("z1");
    expect(outUrl.searchParams.get("sub4")).toBe("fallback_s4");
    expect(outUrl.searchParams.get("sub5")).toBe("fallback_s5");

    expect(aePoints).toHaveLength(1);
    expect(aePoints[0].blobs[0]).toBe(incomingClickId);
    expect(aePoints[0].blobs[16]).toBe("fallback_s4");
    expect(aePoints[0].blobs[17]).toBe("fallback_s5");
  });

  it("classifies Google organic_search vs gclid paid_search override, validates fpHash/sessionId, and propagates W3C traceparent", async () => {
    const db = await createTestD1();
    const bridgeKey = await seedServiceKey(db, "emdash:bridge");
    const aePoints: any[] = [];
    const spy = createSpyTelemetryPort();
    const testApp = new Hono<{ Bindings: any }>();
    testApp.route(
      "/api/v1",
      createV1Router((env) => ({
        ...createDefaultV1Adapters(env),
        telemetry: spy.port,
      })),
    );

    const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
    const spanId = "00f067aa0ba902b7";
    const traceparent = `00-${traceId}-${spanId}-01`;
    const validFpHash = `h1:${"deadbeef".repeat(4)}`;
    const sessionId = "sid_m9x2k1_abc123";

    // 1. Google search referrer + valid fpHash/sessionId + W3C traceparent -> organic_search + unified 30-char clickId
    const organicRes = await testApp.request(
      "/api/v1/events/emdash-go",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridgeKey.token}`,
          "content-type": "application/json",
          traceparent,
          "X-Correlation-Id": "corr-obs2-001",
        },
        body: JSON.stringify({
          siteKey: "em-isuyee",
          offerSlug: "surfshark-vpn",
          targetUrl: "https://partner.example.com/offer?subid={click_id}",
          siteHost: "em.isuyee.com",
          sessionId,
          fpHash: validFpHash,
          visitor: {
            country: "US",
            userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/131.0.0.0",
            referrer: "https://www.google.com/search?q=x",
          },
        }),
      },
      { DB: db, CLICK_AE: { writeDataPoint: (p: any) => aePoints.push(p) } } as any,
    );

    expect(organicRes.status).toBe(200);
    expect(organicRes.headers.get("x-trace-id")).toBe(traceId);
    const organicBody: any = await organicRes.json();
    expect(organicBody.ok).toBe(true);
    expect(organicBody.data.clickId).toHaveLength(30);
    expect(isUnifiedClickId(organicBody.data.clickId)).toBe(true);
    expect(organicBody.data.channel).toBe("organic_search");
    expect(organicBody.data.searchEngine).toBe("google");
    expect(organicBody.data.sourceId).toBe("emdash_organic_search");

    expect(spy.events).toHaveLength(1);
    expect(spy.events[0]).toMatchObject({
      event: "v1_api_telemetry",
      route: "/api/v1/events/emdash-go",
      status: 200,
      traceId,
      correlationId: "corr-obs2-001",
    });

    expect(aePoints).toHaveLength(1);
    expect(aePoints[0].blobs[4]).toBe("emdash_organic_search");
    expect(aePoints[0].blobs[10]).toBe("https://www.google.com/search?q=x");
    const reqCtx = JSON.parse(aePoints[0].blobs[18]);
    expect(reqCtx).toMatchObject({
      channel: "organic_search",
      searchEngine: "google",
      sessionId,
      fpHash: validFpHash,
    });
    const extraCtx = JSON.parse(aePoints[0].blobs[19]);
    expect(extraCtx).toMatchObject({
      channel: "organic_search",
      searchEngine: "google",
      sessionId,
      fpHash: validFpHash,
    });

    // 2. gclid overrides Google organic referrer -> paid_search
    const paidRes = await testApp.request(
      "/api/v1/events/emdash-go",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridgeKey.token}`,
          "content-type": "application/json",
          traceparent: `00-${"0".repeat(32)}-${spanId}-01`, // invalid all-zero traceId must NOT propagate
        },
        body: JSON.stringify({
          siteKey: "em-isuyee",
          offerSlug: "surfshark-vpn",
          targetUrl: "https://partner.example.com/offer?subid={click_id}",
          clickTokens: { gclid: "Cj0KCQiA-paid-override" },
          visitor: {
            referrer: "https://www.google.com/search?q=x",
          },
        }),
      },
      { DB: db, CLICK_AE: { writeDataPoint: (p: any) => aePoints.push(p) } } as any,
    );

    expect(paidRes.status).toBe(200);
    expect(paidRes.headers.get("x-trace-id")).toBeNull();
    const paidBody: any = await paidRes.json();
    expect(paidBody.data.channel).toBe("paid_search");
    expect(paidBody.data.searchEngine).toBeNull();
    expect(paidBody.data.sourceId).toBe("paid_search");
    expect(isUnifiedClickId(paidBody.data.clickId)).toBe(true);
    expect(spy.events[1].traceId).toBeUndefined();

    // 3. Invalid fpHash (raw fingerprint string) rejected with 400 validation_error
    const badFpRes = await testApp.request(
      "/api/v1/events/emdash-go",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridgeKey.token}`,
          "content-type": "application/json",
          traceparent,
        },
        body: JSON.stringify({
          siteKey: "em-isuyee",
          offerSlug: "surfshark-vpn",
          targetUrl: "https://partner.example.com/offer?subid={click_id}",
          fpHash: "raw-canvas-webgl-fingerprint-plaintext",
        }),
      },
      { DB: db } as any,
    );

    expect(badFpRes.status).toBe(400);
    expect(badFpRes.headers.get("x-trace-id")).toBe(traceId);
    const badFpBody: any = await badFpRes.json();
    expect(badFpBody.ok).toBe(false);
    expect(badFpBody.error.code).toBe("validation_error");
    expect(spy.events[2].traceId).toBe(traceId);
  });

  it("exposes POST /api/v1/events/emdash-cta with identical emdash:bridge contract & anti-mixup headers", async () => {
    const db = await createTestD1();
    const bridgeKey = await seedServiceKey(db, "emdash:bridge");

    const res = await app.request(
      "/api/v1/events/emdash-cta",
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridgeKey.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          siteKey: "em-isuyee",
          offerSlug: "surfshark-vpn",
          targetUrl: "https://partner.example.com/offer?subid={click_id}",
        }),
      },
      { DB: db } as any,
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("private");
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as { ok: boolean; data: { clickId: string; redirectUrl: string } };
    expect(body.ok).toBe(true);
    expect(isUnifiedClickId(body.data.clickId)).toBe(true);
    expect(body.data.redirectUrl).toContain(body.data.clickId);
  });
});
