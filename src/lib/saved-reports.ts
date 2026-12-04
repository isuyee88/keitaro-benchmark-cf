/**
 * src/lib/saved-reports.ts —— #492 Create Report 保存报表配置持久化。
 *
 * 存储：复用 `app_settings`（key = "saved_reports"，不在 SETTINGS_KEYS 白名单内，不影响设置页），
 * 零 D1 迁移；上限 50 条、总字节 ≤ 64 KiB，全部 D1 读写走 `../infra/db`。
 */
import { z } from "zod";

import { executeSql, queryOne, type DbLike } from "../infra/db";

export const SAVED_REPORTS_KEY = "saved_reports";
export const MAX_SAVED_REPORTS = 50;
export const MAX_SAVED_REPORTS_BYTES = 64 * 1024;

export const savedReportInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  dims: z.array(z.string().trim().min(1).max(64)).min(1).max(5),
  filters: z.record(z.string().max(64), z.string().max(256)).default({}),
  range: z.string().trim().max(32).nullable().default("24h"),
  since: z.string().trim().max(64).nullable().default(null),
  until: z.string().trim().max(64).nullable().default(null),
  timeBasis: z.enum(["click", "conversion"]).default("conversion"),
  columns: z.array(z.string().trim().min(1).max(64)).max(50).optional(),
});

export type SavedReportInput = z.infer<typeof savedReportInputSchema>;

export interface SavedReportPreset extends SavedReportInput {
  id: string;
  createdAt: string;
  updatedAt: string;
}

const storedReportSchema = savedReportInputSchema.extend({
  id: z.string().min(1).max(64),
  createdAt: z.string(),
  updatedAt: z.string(),
});

function parseStoredReports(raw: string | null | undefined): SavedReportPreset[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SavedReportPreset[] = [];
    for (const item of parsed) {
      const checked = storedReportSchema.safeParse(item);
      if (checked.success) out.push(checked.data);
    }
    return out;
  } catch {
    return [];
  }
}

async function writeStoredReports(db: DbLike, reports: SavedReportPreset[]): Promise<void> {
  const json = JSON.stringify(reports);
  if (new TextEncoder().encode(json).length > MAX_SAVED_REPORTS_BYTES) {
    throw new Error("saved reports storage budget exceeded");
  }
  await executeSql(
    db,
    `INSERT INTO app_settings (key, value, updated_at)
     VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    [SAVED_REPORTS_KEY, json],
  );
}

export async function listSavedReports(db: DbLike): Promise<SavedReportPreset[]> {
  const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = ?", [
    SAVED_REPORTS_KEY,
  ]);
  return parseStoredReports(row?.value);
}

export async function saveSavedReport(
  db: DbLike,
  input: SavedReportInput,
): Promise<{ report: SavedReportPreset; reports: SavedReportPreset[] }> {
  const existing = await listSavedReports(db);
  const now = new Date().toISOString();
  const sameIndex = existing.findIndex((item) => item.name.toLowerCase() === input.name.toLowerCase());
  let report: SavedReportPreset;
  let next: SavedReportPreset[];
  if (sameIndex >= 0) {
    report = { ...input, id: existing[sameIndex].id, createdAt: existing[sameIndex].createdAt, updatedAt: now };
    next = [report, ...existing.filter((_, idx) => idx !== sameIndex)];
  } else {
    if (existing.length >= MAX_SAVED_REPORTS) {
      throw new Error(`saved reports limit (${MAX_SAVED_REPORTS}) reached`);
    }
    report = { ...input, id: crypto.randomUUID(), createdAt: now, updatedAt: now };
    next = [report, ...existing];
  }
  await writeStoredReports(db, next);
  return { report, reports: next };
}

export async function deleteSavedReport(
  db: DbLike,
  id: string,
): Promise<{ deleted: boolean; reports: SavedReportPreset[] }> {
  const existing = await listSavedReports(db);
  const next = existing.filter((item) => item.id !== id);
  if (next.length === existing.length) return { deleted: false, reports: existing };
  await writeStoredReports(db, next);
  return { deleted: true, reports: next };
}
