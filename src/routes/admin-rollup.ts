// routes/admin-rollup.ts —— M5 汇总运维入口（受 /api/admin/* 守卫保护）。
// POST /api/admin/rollup?hours=1..24&from_iso=  → 立即汇总（可回填历史小时；默认最近 24 个完整小时）
// GET  /api/admin/rollup/status                 → hour_utc 游标分页（默认 48 条）
import { Hono } from "hono";

import type { Env } from "../types";
import { queryAll, queryOne } from "../infra/db";
import { isHourISO, recentCompleteHours, runRollup } from "../lib/rollup";
import { parseLogSearch } from "../lib/log-search";
import { rollupFreshnessSloHours } from "../lib/env-tuning";

export const adminRollup = new Hono<{ Bindings: Env }>();

const MAX_HOURS = 24;
/** #1034 Rollup 新鲜度 SLO 阈值（小时）：最新成功汇总距当前完整小时超过 3h 判定为 stale。 */
export const ROLLUP_FRESHNESS_SLO_HOURS = 3;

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
  } catch (e: any) {
    return c.json({ ok: false, error: e?.message || "rollup failed" }, 502);
  }
});

adminRollup.get("/status", async (c) => {
  const limit = Number(c.req.query("limit") ?? 48);
  const before = c.req.query("before");
  const until = c.req.query("until_iso") ?? new Date().toISOString();
  const canonical = (value: string) =>
    value.length <= 64 && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    return c.json({ ok: false, error: "bad limit, 1..200 required" }, 400);
  if (before !== undefined && (!canonical(before) || !isHourISO(before)))
    return c.json({ ok: false, error: "bad before, whole-hour UTC ISO required" }, 400);
  if (!canonical(until)) return c.json({ ok: false, error: "bad until_iso, canonical UTC ISO required" }, 400);
  // #528：Maintenance → System 日志改服务端检索（此前只在已加载的 48 行里客户端过滤，
  // 排障要按错误文本翻页找历史记录）。q 同时匹配小时与错误文本，level 精确过滤成败。
  const since = c.req.query("since_iso");
  if (since !== undefined && (!canonical(since) || !isHourISO(since)))
    return c.json({ ok: false, error: "bad since_iso, whole-hour UTC ISO required" }, 400);
  if (since !== undefined && since >= until)
    return c.json({ ok: false, error: "since_iso must be before until_iso" }, 400);
  const rawLevel = c.req.query("level");
  const level = rawLevel === "ok" || rawLevel === "error" ? rawLevel : undefined;
  if (rawLevel !== undefined && !level) return c.json({ ok: false, error: "bad level, ok|error required" }, 400);
  let q: string | undefined;
  try {
    q = parseLogSearch(c.req.queries("q"));
  } catch (error) {
    return c.json({ ok: false, error: (error as Error).message }, 400);
  }

  const where = ["hour_utc < ?"];
  const params: (string | number)[] = [until];
  if (since !== undefined) {
    where.push("hour_utc >= ?");
    params.push(since);
  }
  if (before !== undefined) {
    where.push("hour_utc < ?");
    params.push(before);
  }
  if (level) {
    where.push("ok = ?");
    params.push(level === "ok" ? 1 : 0);
  }
  if (q) {
    // LIKE 通配符按字面匹配：用户输入的 % 与 _ 不做通配。
    const needle = `%${q.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
    where.push("(hour_utc LIKE ? ESCAPE '\\' OR error LIKE ? ESCAPE '\\')");
    params.push(needle, needle);
  }
  try {
    const records = await queryAll<Record<string, unknown>>(
      c.env.DB,
      `SELECT hour_utc AS hour, rows, ok, error, updated_at AS updatedAt FROM rollup_runs
       WHERE ${where.join(" AND ")} ORDER BY hour_utc DESC LIMIT ?`,
      [...params, limit + 1],
    );
    const hasMore = records.length > limit;
    const runs = records.slice(0, limit).map((r: any) => ({
      hour: String(r.hour),
      rows: Number(r.rows) || 0,
      ok: Number(r.ok) === 1,
      error: r.error ?? null,
      updatedAt: String(r.updatedAt),
    }));
    return c.json({
      ok: true,
      runs,
      limit,
      until_iso: until,
      since_iso: since ?? null,
      level: level ?? null,
      q,
      has_more: hasMore,
      next_before: hasMore ? runs.at(-1)!.hour : null,
    });
  } catch {
    return c.json({ ok: false, error: "rollup_status_unavailable" }, 502);
  }
});
