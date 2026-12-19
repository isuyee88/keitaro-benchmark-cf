// alarm-rules-store.ts —— Q3 #953 / #1185 D4 F4：告警规则的 D1 持久化（表见 migrations/0068 + 0094）。
// 通过 infra/db 单一入口访问（#719/#753）；给 cron 定时评估提供 listEnabled，给规则管理提供 all/get/upsert/delete，
// 并承担作用域目标的存在性/活跃目标查询（通配 `*` 有界迭代的数据侧）。
// 评估语义不在本文件（见 src/lib/alarm-rules.ts #1004）。
import { executeSql, queryAll, queryOne, type DbLike } from "../infra/db";
import { ALARM_WILDCARD_LIMIT, alarmScopeOf, type AlarmRule, type AlarmScopeType } from "./alarm-rules";

export type AlarmRulesRow = {
  id: string;
  metric: AlarmRule["metric"];
  channel: AlarmRule["channel"];
  roi_below: number | null;
  conversion_drop_rate: number | null;
  cap_ratio: number | null;
  cooldown_ms: number;
  enabled: number;
  scope_type: string | null;
  campaign_id: string | null;
  offer_id: string | null;
};

const RULE_COLUMNS =
  "id, metric, channel, roi_below, conversion_drop_rate, cap_ratio, cooldown_ms, enabled, scope_type, campaign_id, offer_id";

/** 作用域归一 + 目标非空校验（fail-closed：campaign/offer 缺目标不得退化成通配 `*`）。 */
function scopedRowTarget(row: AlarmRulesRow): { scopeType: AlarmScopeType; target: string } | null {
  const scopeType: AlarmScopeType =
    row.scope_type === "campaign" || row.scope_type === "offer" ? row.scope_type : "account";
  if (scopeType === "account") return { scopeType, target: "" };
  const target = scopeType === "campaign" ? (row.campaign_id ?? "").trim() : (row.offer_id ?? "").trim();
  return target ? { scopeType, target } : null;
}

function metricThresholdOf(row: AlarmRulesRow): Partial<AlarmRule> {
  if (row.metric === "roi" && row.roi_below != null) return { roiBelow: row.roi_below };
  if (row.metric === "conversionDrop" && row.conversion_drop_rate != null)
    return { conversionDropRate: row.conversion_drop_rate };
  if (row.metric === "capHit" && row.cap_ratio != null) return { capRatio: row.cap_ratio };
  return {};
}

function rowToRule(row: AlarmRulesRow): AlarmRule | null {
  const scoped = scopedRowTarget(row);
  if (!scoped) return null;
  const base: AlarmRule = {
    id: row.id,
    metric: row.metric,
    channel: row.channel,
    cooldownMs: Number(row.cooldown_ms),
    scopeType: scoped.scopeType,
    enabled: row.enabled === 1,
    ...metricThresholdOf(row),
  };
  if (scoped.scopeType === "campaign") base.campaignId = scoped.target;
  if (scoped.scopeType === "offer") base.offerId = scoped.target;
  return base;
}

function rowsToRules(rows: AlarmRulesRow[]): AlarmRule[] {
  return rows.map(rowToRule).filter((rule): rule is AlarmRule => rule !== null);
}

/** 列出启用的告警规则（供 cron 评估）。 */
export async function listEnabledAlarmRules(db: DbLike): Promise<AlarmRule[]> {
  const rows = await queryAll<AlarmRulesRow>(db, `SELECT ${RULE_COLUMNS} FROM alarm_rules WHERE enabled=1 ORDER BY id`);
  return rowsToRules(rows);
}

/** 列出全部规则（含停用；供管理端 GET / 展示 seed 停用规则）。 */
export async function listAllAlarmRules(db: DbLike): Promise<AlarmRule[]> {
  const rows = await queryAll<AlarmRulesRow>(db, `SELECT ${RULE_COLUMNS} FROM alarm_rules ORDER BY id`);
  return rowsToRules(rows);
}

/** 读取单条规则（含停用）；不存在返回 null。供 PUT 保留 enabled / 写入 before 审计。 */
export async function getAlarmRule(db: DbLike, id: string): Promise<AlarmRule | null> {
  const row = await queryOne<AlarmRulesRow>(db, `SELECT ${RULE_COLUMNS} FROM alarm_rules WHERE id = ?1`, [id]);
  return row ? rowToRule(row) : null;
}

/** 写入/替换一条规则（INSERT OR REPLACE）。enabled 缺省按启用处理（兼容旧调用方）。 */
export async function upsertAlarmRule(db: DbLike, rule: AlarmRule): Promise<void> {
  const scope = alarmScopeOf(rule);
  const enabled = rule.enabled === false ? 0 : 1;
  await executeSql(
    db,
    `INSERT OR REPLACE INTO alarm_rules
       (id, metric, channel, roi_below, conversion_drop_rate, cap_ratio, cooldown_ms, enabled,
        scope_type, campaign_id, offer_id, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
    [
      rule.id,
      rule.metric,
      rule.channel,
      rule.metric === "roi" ? (rule.roiBelow ?? null) : null,
      rule.metric === "conversionDrop" ? (rule.conversionDropRate ?? null) : null,
      rule.metric === "capHit" ? (rule.capRatio ?? null) : null,
      rule.cooldownMs,
      enabled,
      scope.scopeType,
      scope.scopeType === "campaign" ? scope.scopeId : null,
      scope.scopeType === "offer" ? scope.scopeId : null,
    ],
  );
}

/** 删除一条规则（幂等）。 */
export async function deleteAlarmRule(db: DbLike, id: string): Promise<void> {
  await executeSql(db, `DELETE FROM alarm_rules WHERE id=?`, [id]);
}

/** 作用域目标是否存在且未归档（'*' 由调用方先行放行）。 */
export async function alarmScopeTargetExists(db: DbLike, scopeType: AlarmScopeType, scopeId: string): Promise<boolean> {
  if (scopeType === "campaign") {
    const row = await queryOne<{ ok: number }>(
      db,
      "SELECT 1 AS ok FROM campaigns WHERE CAST(id AS TEXT) = ?1 AND archived_at IS NULL",
      [scopeId],
    );
    return Boolean(row);
  }
  if (scopeType === "offer") {
    const row = await queryOne<{ ok: number }>(
      db,
      "SELECT 1 AS ok FROM offers WHERE CAST(id AS TEXT) = ?1 AND archived_at IS NULL",
      [scopeId],
    );
    return Boolean(row);
  }
  return true;
}

/**
 * 通配 `'*'` 展开：未归档且活跃的目标 id，按 id 升序、最多 limit（硬上限 ALARM_WILDCARD_LIMIT）。
 * campaign 取 state='active'；offer 取 status='active'（paused/inactive 不参与告警）。
 */
export async function listActiveAlarmScopeTargets(
  db: DbLike,
  scopeType: AlarmScopeType,
  limit: number = ALARM_WILDCARD_LIMIT,
): Promise<string[]> {
  const capped = Math.max(1, Math.min(Math.trunc(limit), ALARM_WILDCARD_LIMIT));
  const rows =
    scopeType === "campaign"
      ? await queryAll<{ id: string }>(
          db,
          "SELECT CAST(id AS TEXT) AS id FROM campaigns WHERE archived_at IS NULL AND state='active' ORDER BY campaigns.id LIMIT ?1",
          [capped],
        )
      : scopeType === "offer"
        ? await queryAll<{ id: string }>(
            db,
            "SELECT CAST(id AS TEXT) AS id FROM offers WHERE archived_at IS NULL AND status='active' ORDER BY offers.id LIMIT ?1",
            [capped],
          )
        : [];
  return rows.map((row) => String(row.id));
}
