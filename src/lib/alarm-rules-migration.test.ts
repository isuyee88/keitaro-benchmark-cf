// alarm-rules-migration.test.ts —— #1185 D4 F4：0094 迁移（作用域列 + 索引 + 默认 seed）在真实 SQLite 上的语义。
// 用 createTestD1 原样执行整条迁移链（含 0094），覆盖：seed 内容/默认停用、seed 幂等（不覆盖管理员改动）、
// 旧行默认 account 语义、scope_type CHECK、索引存在。
import { describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";

// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
const { readFileSync } = await import("node:fs");

interface RuleRow {
  id: string;
  metric: string;
  channel: string;
  roi_below: number | null;
  conversion_drop_rate: number | null;
  cap_ratio: number | null;
  cooldown_ms: number;
  enabled: number;
  scope_type: string;
  campaign_id: string | null;
  offer_id: string | null;
}

const SEED_SQL = "migrations/0094_alarm_rules_scope.sql";

/** 提取迁移中的 `INSERT OR IGNORE INTO alarm_rules ...` 语句（模拟迁移被重复执行 / seed 重放）。 */
function seedStatements(): string[] {
  const code = readFileSync(SEED_SQL, "utf8")
    .split(/\r?\n/)
    .filter((line: string) => !line.trim().startsWith("--"))
    .join("\n");
  return code
    .split(";")
    .map((stmt: string) => stmt.trim())
    .filter((stmt: string) => /^INSERT\s+OR\s+IGNORE\s+INTO\s+alarm_rules/i.test(stmt));
}

async function selectRules(db: any): Promise<RuleRow[]> {
  return (await db.prepare("SELECT * FROM alarm_rules ORDER BY id").all()).results as RuleRow[];
}

describe("0094_alarm_rules_scope migration（#1185 D4 F4）", () => {
  it("seeds 4 conservative default rules with deterministic ids and enabled=0", async () => {
    const db = await createTestD1();
    try {
      const rows = await selectRules(db);
      expect(rows.map((r) => r.id)).toEqual([
        "seed:account-roi-loss",
        "seed:campaign-conversion-drop",
        "seed:campaign-roi-loss",
        "seed:offer-cap-hit",
      ]);
      expect(rows.every((r) => r.enabled === 0)).toBe(true); // 保守上线：默认停用
      expect(rows.every((r) => r.channel === "feishu")).toBe(true);
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      expect(byId["seed:account-roi-loss"]).toMatchObject({
        metric: "roi",
        scope_type: "account",
        campaign_id: null,
        offer_id: null,
        roi_below: 0,
        cooldown_ms: 3_600_000,
      });
      expect(byId["seed:campaign-roi-loss"]).toMatchObject({
        metric: "roi",
        scope_type: "campaign",
        campaign_id: "*",
        offer_id: null,
        roi_below: 0,
      });
      expect(byId["seed:campaign-conversion-drop"]).toMatchObject({
        metric: "conversionDrop",
        scope_type: "campaign",
        campaign_id: "*",
        conversion_drop_rate: 0.5,
      });
      expect(byId["seed:offer-cap-hit"]).toMatchObject({
        metric: "capHit",
        scope_type: "offer",
        campaign_id: null,
        offer_id: "*",
        cap_ratio: 0.9,
        cooldown_ms: 1_800_000,
      });
    } finally {
      db.close();
    }
  });

  it("seed is idempotent and never overwrites an admin-modified seed row", async () => {
    const db = await createTestD1();
    try {
      const before = await selectRules(db);
      for (const stmt of seedStatements()) db.raw.exec(`${stmt};`);
      expect(await selectRules(db)).toEqual(before);

      // 管理员手工启用/调阈值后再次重放 seed：OR IGNORE 保留管理员改动。
      db.raw.exec("UPDATE alarm_rules SET enabled=1, roi_below=-0.25 WHERE id='seed:account-roi-loss'");
      for (const stmt of seedStatements()) db.raw.exec(`${stmt};`);
      const rows = await selectRules(db);
      expect(rows).toHaveLength(4);
      const row = rows.find((r) => r.id === "seed:account-roi-loss");
      expect(row).toMatchObject({ enabled: 1, roi_below: -0.25 });
    } finally {
      db.close();
    }
  });

  it("legacy rows (old columns only) default to account scope and stay enabled", async () => {
    const db = await createTestD1();
    try {
      db.raw.exec(
        `INSERT INTO alarm_rules (id, metric, channel, roi_below, cooldown_ms)
         VALUES ('legacy-roi', 'roi', 'feishu', 0, 3600000)`,
      );
      const legacy = (await selectRules(db)).find((r) => r.id === "legacy-roi") as RuleRow;
      expect(legacy).toMatchObject({
        scope_type: "account",
        campaign_id: null,
        offer_id: null,
        enabled: 1,
        roi_below: 0,
      });
    } finally {
      db.close();
    }
  });

  it("enforces scope_type CHECK and creates the scope index", async () => {
    const db = await createTestD1();
    try {
      expect(() =>
        db.raw.exec(
          `INSERT INTO alarm_rules (id, metric, channel, roi_below, cooldown_ms, scope_type)
           VALUES ('bad-scope', 'roi', 'feishu', 0, 3600000, 'flow')`,
        ),
      ).toThrow();
      for (const scopeType of ["account", "campaign", "offer"]) {
        db.raw.exec(
          `INSERT INTO alarm_rules (id, metric, channel, roi_below, cooldown_ms, scope_type)
           VALUES ('ok-${scopeType}', 'roi', 'feishu', 0, 3600000, '${scopeType}')`,
        );
      }
      const index = db.raw
        .prepare("SELECT name, sql FROM sqlite_master WHERE type='index' AND name='idx_alarm_rules_scope'")
        .get() as { name: string; sql: string } | undefined;
      expect(index?.name).toBe("idx_alarm_rules_scope");
      expect(index?.sql).toContain("enabled");
      expect(index?.sql).toContain("scope_type");
      expect(index?.sql).toContain("campaign_id");
      expect(index?.sql).toContain("offer_id");
    } finally {
      db.close();
    }
  });
});
