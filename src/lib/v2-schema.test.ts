import { describe, it, expect, beforeAll, afterAll } from "vitest";

import { createTestD1 } from "./testing/sqlite-d1";

let db: any;

beforeAll(async () => {
  db = await createTestD1();
});

afterAll(() => db?.close?.());

describe("0083 v2 three-plane foundation schema", () => {
  it("migration chain reaches 1.71.0 (0085 rum_vitals_hourly) and keeps external_api_keys untouched", () => {
    const version = db.raw.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get() as {
      value: string;
    };
    expect(version.value).toBe("1.71.0");

    const extKeys = db.raw
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'external_api_keys'")
      .get();
    expect(extKeys).toBeTruthy();
  });

  it("creates service_api_keys with scope/hash CHECK constraints and indexes", () => {
    const cols = (db.raw.prepare("PRAGMA table_info(service_api_keys)").all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(cols).toEqual(
      expect.arrayContaining([
        "id",
        "name",
        "scope",
        "key_hash",
        "key_prefix",
        "created_by",
        "created_at",
        "last_used_at",
        "expires_at",
        "revoked_at",
      ]),
    );

    const indexes = (
      db.raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'service_api_keys'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(indexes).toEqual(expect.arrayContaining(["idx_service_api_keys_created", "idx_service_api_keys_scope"]));

    const validScopes = ["read:overview", "agent:read", "agent:operate", "agent:delete", "emdash:bridge"] as const;
    validScopes.forEach((scope, idx) => {
      const hash = String(idx).repeat(64);
      db.raw
        .prepare(
          `INSERT INTO service_api_keys (id, name, scope, key_hash, key_prefix, created_by)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(`sk-${idx}`, `key-${scope}`, scope, hash, "trk_svc_", "admin");
    });

    // Default scope should be read:overview
    const defaultHash = "a".repeat(64);
    db.raw
      .prepare(
        `INSERT INTO service_api_keys (id, name, key_hash, key_prefix, created_by)
         VALUES ('sk-default', 'default-scope', ?, 'trk_svc_', 'admin')`,
      )
      .run(defaultHash);
    const defaultRow = db.raw
      .prepare("SELECT scope, created_at FROM service_api_keys WHERE id = 'sk-default'")
      .get() as {
      scope: string;
      created_at: string;
    };
    expect(defaultRow.scope).toBe("read:overview");
    expect(defaultRow.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // Invalid scope rejected
    expect(() =>
      db.raw
        .prepare(
          `INSERT INTO service_api_keys (id, name, scope, key_hash, key_prefix, created_by)
           VALUES ('sk-bad-scope', 'bad', 'admin:all', ?, 'trk_svc_', 'admin')`,
        )
        .run("b".repeat(64)),
    ).toThrow();

    // Non-64-char or non-lowercase-hex key_hash rejected
    expect(() =>
      db.raw
        .prepare(
          `INSERT INTO service_api_keys (id, name, scope, key_hash, key_prefix, created_by)
           VALUES ('sk-short-hash', 'short', 'read:overview', 'deadbeef', 'trk_svc_', 'admin')`,
        )
        .run(),
    ).toThrow();
    expect(() =>
      db.raw
        .prepare(
          `INSERT INTO service_api_keys (id, name, scope, key_hash, key_prefix, created_by)
           VALUES ('sk-upper-hash', 'upper', 'read:overview', ?, 'trk_svc_', 'admin')`,
        )
        .run("A".repeat(64)),
    ).toThrow();

    // Duplicate key_hash rejected
    expect(() =>
      db.raw
        .prepare(
          `INSERT INTO service_api_keys (id, name, scope, key_hash, key_prefix, created_by)
           VALUES ('sk-dup-hash', 'dup', 'read:overview', ?, 'trk_svc_', 'admin')`,
        )
        .run(defaultHash),
    ).toThrow();
  });

  it("creates external_bindings with entity_type/status CHECK, composite UNIQUE, and internal index", () => {
    const indexes = (
      db.raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'external_bindings'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(indexes).toContain("idx_external_bindings_internal");

    const validTypes = ["campaign", "offer", "source", "network", "zone", "landing"] as const;
    validTypes.forEach((entityType, idx) => {
      db.raw
        .prepare(
          `INSERT INTO external_bindings (id, platform, account_id, entity_type, external_id, internal_id)
           VALUES (?, 'propellerads', 'acct-1', ?, ?, ?)`,
        )
        .run(`eb-${idx}`, entityType, `ext-${idx}`, `int-${idx}`);
    });

    // Same external_id on a different account_id is allowed
    db.raw
      .prepare(
        `INSERT INTO external_bindings (id, platform, account_id, entity_type, external_id, internal_id, status)
         VALUES ('eb-acct2', 'propellerads', 'acct-2', 'campaign', 'ext-0', 'int-99', 'paused')`,
      )
      .run();

    // Default account_id='' and status='active'
    db.raw
      .prepare(
        `INSERT INTO external_bindings (id, platform, entity_type, external_id, internal_id)
         VALUES ('eb-defaults', 'activerevenue', 'zone', 'z-1', 'z-int-1')`,
      )
      .run();
    const defRow = db.raw
      .prepare("SELECT account_id, status, created_at, updated_at FROM external_bindings WHERE id = 'eb-defaults'")
      .get() as { account_id: string; status: string; created_at: string; updated_at: string };
    expect(defRow.account_id).toBe("");
    expect(defRow.status).toBe("active");
    expect(defRow.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(defRow.updated_at).toMatch(/^\d{4}-\d{2}-\d{2}T/);

    // Duplicate (platform, account_id, entity_type, external_id) rejected
    expect(() =>
      db.raw
        .prepare(
          `INSERT INTO external_bindings (id, platform, account_id, entity_type, external_id, internal_id)
           VALUES ('eb-dup', 'propellerads', 'acct-1', 'campaign', 'ext-0', 'int-other')`,
        )
        .run(),
    ).toThrow();

    // Invalid entity_type rejected
    expect(() =>
      db.raw
        .prepare(
          `INSERT INTO external_bindings (id, platform, entity_type, external_id, internal_id)
           VALUES ('eb-bad-type', 'propellerads', 'domain', 'd-1', 'int-d-1')`,
        )
        .run(),
    ).toThrow();

    // Invalid status rejected
    expect(() =>
      db.raw
        .prepare(
          `INSERT INTO external_bindings (id, platform, entity_type, external_id, internal_id, status)
           VALUES ('eb-bad-status', 'propellerads', 'campaign', 'ext-bad', 'int-bad', 'deleted')`,
        )
        .run(),
    ).toThrow();
  });

  it("creates entity_revisions and api_idempotency_keys with required columns and indexes", () => {
    const revIndexes = (
      db.raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'entity_revisions'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(revIndexes).toEqual(expect.arrayContaining(["idx_entity_revisions_entity", "idx_entity_revisions_actor"]));

    db.raw
      .prepare(
        `INSERT INTO entity_revisions (id, entity_type, entity_id, action, before_json, after_json, actor_trace, idempotency_key)
         VALUES ('rev-1', 'campaign', '42', 'update', '{"status":"active"}', '{"status":"paused"}', 'agent:key-1', 'idem-1')`,
      )
      .run();
    const rev = db.raw.prepare("SELECT * FROM entity_revisions WHERE id = 'rev-1'").get() as Record<string, unknown>;
    expect(rev.entity_type).toBe("campaign");
    expect(rev.actor_trace).toBe("agent:key-1");
    expect(rev.idempotency_key).toBe("idem-1");
    expect(typeof rev.created_at).toBe("string");

    const idemIndexes = (
      db.raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'api_idempotency_keys'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(idemIndexes).toContain("idx_api_idempotency_keys_expires");

    db.raw
      .prepare(
        `INSERT INTO api_idempotency_keys (key, method, path, request_hash, status_code, response_json, revision_id, expires_at)
         VALUES ('idem-1', 'POST', '/api/v2/campaigns', 'hash-1', 201, '{"id":42}', 'rev-1', '2026-12-13T00:00:00.000Z')`,
      )
      .run();

    // Primary key uniqueness on key
    expect(() =>
      db.raw
        .prepare(
          `INSERT INTO api_idempotency_keys (key, method, path, request_hash, status_code, response_json, expires_at)
           VALUES ('idem-1', 'POST', '/api/v2/campaigns', 'hash-1', 201, '{}', '2026-12-13T00:00:00.000Z')`,
        )
        .run(),
    ).toThrow();
  });

  it("expands zone_conv_hourly with account_id and creates multi-account zone_account_conv_hourly", () => {
    const zchCols = db.raw.prepare("PRAGMA table_info(zone_conv_hourly)").all() as Array<{
      name: string;
      dflt_value: string | null;
      notnull: number;
    }>;
    const accountIdCol = zchCols.find((c) => c.name === "account_id");
    expect(accountIdCol).toBeTruthy();
    expect(accountIdCol?.notnull).toBe(1);
    expect(accountIdCol?.dflt_value).toBe("''");

    const zchIndexes = (
      db.raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'zone_conv_hourly'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(zchIndexes).toContain("idx_zone_conv_hourly_account_campaign_hour");

    // Existing zone_conv_hourly inserts omitting account_id still work
    db.raw
      .prepare(
        `INSERT INTO zone_conv_hourly (hour_utc, campaign_id, source_id, zone_id, clicks, conversions, spend, revenue)
         VALUES ('2026-12-12T00:00:00Z', '100', '1', 'zone-a', 10, 2, 1.5, 4.0)`,
      )
      .run();
    const zchRow = db.raw
      .prepare("SELECT account_id FROM zone_conv_hourly WHERE campaign_id = '100' AND zone_id = 'zone-a'")
      .get() as { account_id: string };
    expect(zchRow.account_id).toBe("");

    // Multi-account isolated rollup table: same campaign_id + zone_id across different accounts do NOT collide
    const zachIndexes = (
      db.raw
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'zone_account_conv_hourly'")
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    expect(zachIndexes).toContain("idx_zone_account_conv_hourly_campaign_hour");

    db.raw
      .prepare(
        `INSERT INTO zone_account_conv_hourly
         (hour_utc, platform, account_id, campaign_id, source_id, zone_id, clicks, conversions, spend, revenue)
         VALUES
         ('2026-12-12T00:00:00Z', 'propellerads', 'acct-1', '100', '1', 'zone-a', 50, 3, 2.5, 6.0),
         ('2026-12-12T00:00:00Z', 'propellerads', 'acct-2', '100', '1', 'zone-a', 40, 1, 1.2, 2.0)`,
      )
      .run();
    const zachRows = db.raw
      .prepare(
        `SELECT account_id, currency, spend, revenue FROM zone_account_conv_hourly
         WHERE campaign_id = '100' AND zone_id = 'zone-a' ORDER BY account_id`,
      )
      .all() as Array<{ account_id: string; currency: string; spend: number; revenue: number }>;
    expect(zachRows).toEqual([
      { account_id: "acct-1", currency: "USD", spend: 2.5, revenue: 6.0 },
      { account_id: "acct-2", currency: "USD", spend: 1.2, revenue: 2.0 },
    ]);

    // Same (hour_utc, platform, account_id, campaign_id, zone_id) collides as PK
    expect(() =>
      db.raw
        .prepare(
          `INSERT INTO zone_account_conv_hourly
           (hour_utc, platform, account_id, campaign_id, zone_id)
           VALUES ('2026-12-12T00:00:00Z', 'propellerads', 'acct-1', '100', 'zone-a')`,
        )
        .run(),
    ).toThrow();
  });

  it("preserves conversions negative monetary values compatibility", () => {
    db.raw
      .prepare(
        `INSERT INTO conversions (conversion_id, click_id, status, revenue, payout, cost, created_at)
         VALUES ('conv-neg', 'clk-neg', 'rejected', -12.5, -5.0, 0, '2026-12-12T00:00:00Z')`,
      )
      .run();
    const row = db.raw.prepare("SELECT revenue, payout FROM conversions WHERE conversion_id = 'conv-neg'").get() as {
      revenue: number;
      payout: number;
    };
    expect(row.revenue).toBe(-12.5);
    expect(row.payout).toBe(-5.0);
  });
});
