// routes/admin-rollup.ts —— M5 汇总运维入口（受 /api/admin/* 守卫保护）。
// POST /api/admin/rollup?hours=1..24&from_iso=  → 立即汇总（可回填历史小时；默认最近 24 个完整小时）
// GET  /api/admin/rollup/status                 → hour_utc 游标分页（默认 48 条）
import { Hono } from "hono";

import type { Env } from "../types";
import { isHourISO, recentCompleteHours, runRollup } from "../lib/rollup";

export const adminRollup = new Hono<{ Bindings: Env }>();

const MAX_HOURS = 24;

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
  try {
    const res = await c.env.DB.prepare(
      `SELECT hour_utc AS hour, rows, ok, error, updated_at AS updatedAt FROM rollup_runs
       WHERE hour_utc < ?${before ? " AND hour_utc < ?" : ""} ORDER BY hour_utc DESC LIMIT ?`,
    )
      .bind(...(before ? [until, before, limit + 1] : [until, limit + 1]))
      .all();
    const records = res?.results ?? [];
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
      has_more: hasMore,
      next_before: hasMore ? runs.at(-1)!.hour : null,
    });
  } catch {
    return c.json({ ok: false, error: "rollup_status_unavailable" }, 502);
  }
});
