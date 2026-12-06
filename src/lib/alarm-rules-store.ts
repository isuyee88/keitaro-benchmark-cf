// alarm-rules-store.ts —— Q3 #953：告警规则的 D1 持久化（表见 migrations/0068_alarm_rules.sql）。
// 通过 infra/db 单一入口访问（#719/#753）；给 cron 定时评估提供 list，给规则管理提供 upsert/delete。
// 评估语义不在本文件（见 src/lib/alarm-rules.ts #1004）。
import { executeSql, queryAll, type DbLike } from "../infra/db";
import type { AlarmRule } from "./alarm-rules";

export type AlarmRulesRow = {
  id: string;
  metric: AlarmRule["metric"];
  channel: AlarmRule["channel"];
  roi_below: number | null;
  conversion_drop_rate: number | null;
  cap_ratio: number | null;
  cooldown_ms: number;
  enabled: number;
};

function rowToRule(row: AlarmRulesRow): AlarmRule {
  const base: AlarmRule = {
    id: row.id,
    metric: row.metric,
    channel: row.channel,
    cooldownMs: row.cooldown_ms,
  };
  if (row.metric === "roi" && row.roi_below != null) base.roiBelow = row.roi_below;
  if (row.metric === "conversionDrop" && row.conversion_drop_rate != null)
    base.conversionDropRate = row.conversion_drop_rate;
  if (row.metric === "capHit" && row.cap_ratio != null) base.capRatio = row.cap_ratio;
  return base;
}

/** 列出启用的告警规则（供 cron 评估）。 */
export async function listEnabledAlarmRules(db: DbLike): Promise<AlarmRule[]> {
  const rows = await queryAll<AlarmRulesRow>(
    db,
    `SELECT id, metric, channel, roi_below, conversion_drop_rate, cap_ratio, cooldown_ms FROM alarm_rules WHERE enabled=1`,
  );
  return rows.map(rowToRule);
}

/** 写入/替换一条规则（INSERT OR REPLACE）。 */
export async function upsertAlarmRule(db: DbLike, rule: AlarmRule): Promise<void> {
  await executeSql(
    db,
    `INSERT OR REPLACE INTO alarm_rules (id, metric, channel, roi_below, conversion_drop_rate, cap_ratio, cooldown_ms, enabled, updated_at)
     VALUES (?,?,?,?,?,?,?,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
    [
      rule.id,
      rule.metric,
      rule.channel,
      rule.metric === "roi" ? (rule.roiBelow ?? null) : null,
      rule.metric === "conversionDrop" ? (rule.conversionDropRate ?? null) : null,
      rule.metric === "capHit" ? (rule.capRatio ?? null) : null,
      rule.cooldownMs,
    ],
  );
}

/** 删除一条规则（幂等）。 */
export async function deleteAlarmRule(db: DbLike, id: string): Promise<void> {
  await executeSql(db, `DELETE FROM alarm_rules WHERE id=?`, [id]);
}
