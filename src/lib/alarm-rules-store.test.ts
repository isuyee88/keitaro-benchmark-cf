import type { D1Database } from "@cloudflare/workers-types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteAlarmRule, listEnabledAlarmRules, upsertAlarmRule } from "./alarm-rules-store";

const { Miniflare } = await import("miniflare");

const DDL =
  "CREATE TABLE IF NOT EXISTS alarm_rules (id TEXT PRIMARY KEY, metric TEXT NOT NULL, channel TEXT NOT NULL DEFAULT 'feishu', roi_below REAL, conversion_drop_rate REAL, cap_ratio REAL, cooldown_ms INTEGER NOT NULL DEFAULT 3600000, enabled INTEGER NOT NULL DEFAULT 1, updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))); CREATE INDEX IF NOT EXISTS idx_alarm_rules_enabled ON alarm_rules(enabled);";

describe("alarm_rules store (real D1, #953)", () => {
  let runtime: { ready: Promise<URL>; getD1Database(binding: string): Promise<D1Database>; dispose(): Promise<void> };
  let DB: D1Database;

  beforeAll(async () => {
    runtime = new Miniflare({
      workers: [
        {
          config: {
            name: "alarm-rules-store-test",
            compatibilityDate: "2026-11-10",
            manifest: {
              mainModule: "index.js",
              modules: { "index.js": { type: "esm", contents: "export default {}" } },
            },
            env: { DB: { type: "d1", id: "alarm-rules-local" } },
          },
        },
      ],
    });
    await runtime.ready;
    DB = await runtime.getD1Database("DB");
    await DB.exec(DDL);
  });

  afterAll(async () => {
    await runtime.dispose();
  });

  it("upsert + list round-trips a ROI rule", async () => {
    await upsertAlarmRule(DB, { id: "r1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 });
    const rules = await listEnabledAlarmRules(DB);
    expect(rules).toEqual([{ id: "r1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }]);
  });

  it("upsert replace keeps a single row; capHit stores cap_ratio", async () => {
    await upsertAlarmRule(DB, { id: "r1", metric: "roi", channel: "feishu", roiBelow: -0.5, cooldownMs: 60_000 });
    await upsertAlarmRule(DB, { id: "r2", metric: "capHit", channel: "feishu", capRatio: 0.9, cooldownMs: 3_600_000 });
    const rules = await listEnabledAlarmRules(DB);
    expect(rules.length).toBe(2);
    const cap = rules.find((r) => r.id === "r2");
    expect(cap?.metric).toBe("capHit");
    expect(cap?.capRatio).toBe(0.9);
  });

  it("delete is idempotent", async () => {
    await deleteAlarmRule(DB, "r1");
    await deleteAlarmRule(DB, "r1");
    const rules = await listEnabledAlarmRules(DB);
    expect(rules.map((r) => r.id)).toEqual(["r2"]);
  });
});
