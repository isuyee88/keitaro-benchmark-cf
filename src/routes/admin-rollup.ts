// routes/admin-rollup.ts —— M5 汇总运维入口（受 /api/admin/* 守卫保护）。
// POST /api/admin/rollup?hours=1..24&from_iso=  → 立即汇总（可回填历史小时；默认最近 24 个完整小时）
// GET  /api/admin/rollup/status                 → hour_utc 游标分页（默认 48 条）
import { Hono } from "hono";

import type { Env } from "../types";
import { queryAll, queryOne } from "../infra/db";
import { isHourISO, recentCompleteHours, runRollup } from "../lib/rollup";
import { parseLogSearch } from "../lib/log-search";
import { DEFAULT_ROLLUP_FRESHNESS_SLO_HOURS, rollupFreshnessSloHours } from "../lib/env-tuning";
import { safeQueryError } from "../lib/query-error";

export const adminRollup = new Hono<{ Bindings: Env }>();

const MAX_HOURS = 24;
/** #1034 Rollup 新鲜度 SLO 阈值（小时）：最新成功汇总距当前完整小时超过阈值判定为 stale（与 env-tuning SSOT 一致）。 */
export const ROLLUP_FRESHNESS_SLO_HOURS = DEFAULT_ROLLUP_FRESHNESS_SLO_HOURS;

export function computeRollupFreshness(
  latest: { hour_utc: string; updated_at: string } | null | undefined,
  sloHours: number,
  nowMs = Date.now(),
) {
  const expectedCompleteHourMs = Math.floor(nowMs / 3_600_000) * 3_600_000 - 3_600_000;
  const watermarkMs = latest ? Date.parse(latest.hour_utc) : NaN;
  const lagHours = Number.isFinite(watermarkMs)
    ? Math.max(0, Math.round(((expectedCompleteHourMs - watermarkMs) / 3_600_000) * 10) / 10)
    : null;
  const stale = lagHours === null || lagHours > sloHours;
  return {
    watermarkHour: latest?.hour_utc ?? null,
    updatedAt: latest?.updated_at ?? null,
    expectedHour: new Date(expectedCompleteHourMs).toISOString(),
    lagHours,
    sloHours,
    status: stale ? ("stale" as const) : ("fresh" as const),
  };
}

adminRollup.get("/freshness", async (c) => {
  c.header("Cache-Control", "no-store");
  const nowMs = Date.now();
  const latest = await queryOne<{ hour_utc: string; updated_at: string }>(
    c.env.DB,
    "SELECT hour_utc, updated_at FROM rollup_runs WHERE ok = 1 ORDER BY hour_utc DESC LIMIT 1",
  );
  return c.json({
    ok: true,
    ...computeRollupFreshness(latest, rollupFreshnessSloHours(c.env), nowMs),
  });
});

adminRollup.post("/", async (c) => {
  const hoursRaw = c.req.query("hours");
  const hours = hoursRaw == null ? 24 : Number(hoursRaw);
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) {
    return c.json({ ok: false, error: `bad ?hours=, 1..${MAX_HOURS}` }, 400);
  }
  const fromRaw = c.req.query("from_iso");
  if (fromRaw && (!isHourISO(fromRaw) || Number.isNaN(Date.parse(fromRaw)))) {
    return c.json({ ok: false, error: "bad ?from_iso=, whole-hour ISO required" }, 400);
  }
  let list: string[];
  if (fromRaw) {
    const start = Date.parse(fromRaw);
    list = Array.from({ length: hours }, (_, i) => new Date(start + i * 3600_000).toISOString());
  } else {
    list = recentCompleteHours(Date.now(), hours);
  }
  try {
    const results = await runRollup(c.env, list);
    const failed = results.filter((r) => !r.ok).length;
    return c.json({ ok: failed === 0, hours: list, rows: results.reduce((n, r) => n + r.rows, 0), failed, results });
  } catch {
    return c.json({ ok: false, status: 502, ...safeQueryError(c) }, 502);
  }
});

function isCanonicalUtcIso(value: string): boolean {
  return value.length <= 64 && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

interface RollupStatusQuery {
  limit: number;
  before?: string;
  until: string;
  since?: string;
  level?: "ok" | "error";
  q?: string;
}

type RollupParam<T> = T | { ok: false; error: string };

function isParamError<T>(value: RollupParam<T>): value is { ok: false; error: string } {
  return typeof value === "object" && value !== null && "error" in value;
}

/** limit 1..200 整数校验。 */
function rollupLimit(query: (key: string) => string | undefined): RollupParam<number> {
  const limit = Number(query("limit") ?? 48);
  return Number.isInteger(limit) && limit >= 1 && limit <= 200
    ? limit
    : { ok: false, error: "bad limit, 1..200 required" };
}

/** canonical UTC ISO（可要求整点）参数；缺省 → undefined。 */
function rollupIsoParam(
  query: (key: string) => string | undefined,
  key: string,
  wholeHour: boolean,
  label: string,
): RollupParam<string | undefined> {
  const value = query(key);
  if (value === undefined) return undefined;
  if (!isCanonicalUtcIso(value) || (wholeHour && !isHourISO(value)))
    return {
      ok: false,
      error: wholeHour ? `bad ${label}, whole-hour UTC ISO required` : `bad ${label}, canonical UTC ISO required`,
    };
  return value;
}

/** until_iso：缺省 now；必须 canonical UTC ISO。 */
function rollupUntil(query: (key: string) => string | undefined): RollupParam<string> {
  const value = query("until_iso") ?? new Date().toISOString();
  return isCanonicalUtcIso(value) ? value : { ok: false, error: "bad until_iso, canonical UTC ISO required" };
}

/** level：ok|error，缺省 undefined。 */
function rollupLevel(query: (key: string) => string | undefined): RollupParam<"ok" | "error" | undefined> {
  const raw = query("level");
  if (raw === undefined) return undefined;
  return raw === "ok" || raw === "error" ? raw : { ok: false, error: "bad level, ok|error required" };
}

function parseRollupStatusQuery(
  query: (key: string) => string | undefined,
  queries: (key: string) => string[] | undefined,
): { ok: true; value: RollupStatusQuery } | { ok: false; error: string } {
  const limit = rollupLimit(query);
  if (isParamError(limit)) return limit;
  const before = rollupIsoParam(query, "before", true, "before");
  if (isParamError(before)) return before;
  const until = rollupUntil(query);
  if (isParamError(until)) return until;
  const since = rollupIsoParam(query, "since_iso", true, "since_iso");
  if (isParamError(since)) return since;
  if (since !== undefined && since >= until) return { ok: false, error: "since_iso must be before until_iso" };
  const level = rollupLevel(query);
  if (isParamError(level)) return level;
  try {
    return {
      ok: true,
      value: { limit, before, until, since, level, q: parseLogSearch(queries("q")) },
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}

function buildRollupStatusWhere(q: RollupStatusQuery): { sql: string; params: (string | number)[] } {
  const where = ["hour_utc < ?"];
  const params: (string | number)[] = [q.until];
  if (q.since !== undefined) {
    where.push("hour_utc >= ?");
    params.push(q.since);
  }
  if (q.before !== undefined) {
    where.push("hour_utc < ?");
    params.push(q.before);
  }
  if (q.level) {
    where.push("ok = ?");
    params.push(q.level === "ok" ? 1 : 0);
  }
  if (q.q) {
    const needle = `%${q.q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
    where.push("(hour_utc LIKE ? ESCAPE '\\' OR error LIKE ? ESCAPE '\\')");
    params.push(needle, needle);
  }
  return { sql: where.join(" AND "), params };
}

adminRollup.get("/status", async (c) => {
  const parsed = parseRollupStatusQuery(
    (k) => c.req.query(k),
    (k) => c.req.queries(k),
  );
  if (!parsed.ok) return c.json({ ok: false, error: parsed.error }, 400);
  const q = parsed.value;
  const { sql, params } = buildRollupStatusWhere(q);
  try {
    const records = await queryAll<Record<string, unknown>>(
      c.env.DB,
      `SELECT hour_utc AS hour, rows, ok, error, updated_at AS updatedAt FROM rollup_runs
       WHERE ${sql} ORDER BY hour_utc DESC LIMIT ?`,
      [...params, q.limit + 1],
    );
    const hasMore = records.length > q.limit;
    const runs = records.slice(0, q.limit).map((r) => ({
      hour: String(r.hour),
      rows: Number(r.rows) || 0,
      ok: Number(r.ok) === 1,
      error: r.error ?? null,
      updatedAt: String(r.updatedAt),
    }));
    return c.json({
      ok: true,
      runs,
      limit: q.limit,
      until_iso: q.until,
      since_iso: q.since ?? null,
      level: q.level ?? null,
      q: q.q,
      has_more: hasMore,
      next_before: hasMore ? runs.at(-1)!.hour : null,
    });
  } catch {
    return c.json({ ok: false, error: "rollup_status_unavailable" }, 502);
  }
});
