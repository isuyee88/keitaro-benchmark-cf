// settings-audit.ts —— #14 设置变更审计：写入（操作者 + 前后值）与读取。
// 存储为 0019_settings_audit.sql 的 settings_audit 表；before/after 是「该 key 的整页 JSON」，
// 与 app_settings 一行一页的存储形态一致，便于按页回放。
// 保留期取 Settings → System 的 auditLogRetentionDays（0 = 永久保留），写入时顺带清理过期行。
import type { Env } from "../types";
import { executeSql, queryAll, queryOne } from "../infra/db";
import { defaultSettings, isSettingsKey, systemSettingsSchema, type SettingsKey } from "./settings";

export interface SettingsAuditRow {
  id: number;
  key: string;
  actor: string;
  before: unknown;
  after: unknown;
  changedAt: string;
}
interface StoredAuditRow {
  id: number;
  key: string;
  actor: string;
  beforeJson: string | null;
  afterJson: string;
  changedAt: string;
}

const MAX_LIST = 200;
const MAX_AUDIT_BYTES = 4_000_000;

function parseJson(raw: string | null): unknown {
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** 保留天数：读 D1 的 system 页；缺行/损坏回落到代码默认值（7 天）。 */
async function auditRetentionDays(env: Env): Promise<number> {
  try {
    const row = await queryOne<{ value: string }>(env.DB, "SELECT value FROM app_settings WHERE key = 'system'");
    const parsed = row?.value ? systemSettingsSchema.safeParse(parseJson(row.value)) : null;
    return parsed?.success
      ? parsed.data.auditLogRetentionDays
      : (defaultSettings("system") as any).auditLogRetentionDays;
  } catch {
    return (defaultSettings("system") as any).auditLogRetentionDays;
  }
}

/**
 * 记一条变更审计。失败只告警不抛：审计不可用不应阻断设置保存（与运行时 KV 写穿同策略）。
 * before 为本 key 写入前的 JSON 文本（首存为 null）。
 */
export async function writeSettingsAudit(
  env: Env,
  key: SettingsKey,
  actor: string,
  before: string | null,
  after: Record<string, unknown>,
): Promise<void> {
  try {
    await executeSql(
      env.DB,
      "INSERT INTO settings_audit (settings_key, actor, before_json, after_json) VALUES (?, ?, ?, ?)",
      [key, actor, before, JSON.stringify(after)],
    );

    const days = await auditRetentionDays(env);
    if (days > 0) {
      await executeSql(
        env.DB,
        "DELETE FROM settings_audit WHERE changed_at < strftime('%Y-%m-%dT%H:%M:%fZ','now', ?)",
        [`-${days} days`],
      );
    }
  } catch (e) {
    console.warn("[settings] audit write failed", e);
  }
}

/** 最近的变更记录（新→旧）。limit 上限 200，非法值回落 50。 */
export async function listSettingsAudit(env: Env, limitRaw: unknown): Promise<SettingsAuditRow[]> {
  const n = Number(limitRaw);
  const limit = Number.isInteger(n) && n > 0 ? Math.min(n, MAX_LIST) : 50;
  const rows: SettingsAuditRow[] = [];
  let beforeId: number | null = null;
  let bytes = 0;
  while (rows.length < limit && bytes < MAX_AUDIT_BYTES) {
    const batchSize = Math.min(25, limit - rows.length);
    const batch: StoredAuditRow[] = await queryAll<StoredAuditRow>(
      env.DB,
      `SELECT id, settings_key AS key, actor, before_json AS beforeJson, after_json AS afterJson,
              changed_at AS changedAt
         FROM settings_audit WHERE (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?`,
      [beforeId, beforeId, batchSize],
    );
    if (!batch.length) break;
    for (const r of batch) {
      const size = new TextEncoder().encode(`${r.beforeJson ?? ""}${r.afterJson}`).length;
      if (rows.length > 0 && bytes + size > MAX_AUDIT_BYTES) return rows;
      bytes += size;
      rows.push({
        id: Number(r.id),
        key: String(r.key),
        actor: String(r.actor),
        before: parseJson(r.beforeJson),
        after: parseJson(r.afterJson),
        changedAt: String(r.changedAt),
      });
    }
    beforeId = Number(batch.at(-1)!.id);
  }
  return rows;
}

export { MAX_LIST as SETTINGS_AUDIT_MAX_LIST };

// #613：审计视图投影——仅白名单顶层字段名（无值），服务端封顶 25 条；非 view 原响应保持不变。
export const AUDIT_VIEW_LIMIT = 25;

export interface AuditViewRow {
  id: number;
  actor: string;
  key: string;
  changedAt: string;
  firstSave: boolean;
  /** 顶层字段名差集，仅限该设置页 schema 白名单；不含任何值，避免泄露任意/敏感键或原始快照。 */
  changedFields: string[];
}

export function toAuditView(row: SettingsAuditRow): AuditViewRow {
  const asRecord = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const before = asRecord(row.before);
  const after = asRecord(row.after);
  // 未知历史 settings_key（DB 列为 TEXT）不回显任意键：固定 unknown + 空 diff，绝不让未知键进响应。
  const key = isSettingsKey(row.key) ? row.key : null;
  const allowed = key ? new Set(Object.keys(defaultSettings(key) as Record<string, unknown>)) : new Set<string>();
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  const changedFields = [...names]
    .filter((k) => allowed.has(k) && JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .sort();
  return {
    id: row.id,
    actor: row.actor,
    key: key ?? "unknown",
    changedAt: row.changedAt,
    firstSave: row.before == null,
    changedFields,
  };
}
