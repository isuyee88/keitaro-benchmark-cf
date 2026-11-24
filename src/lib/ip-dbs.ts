// ip-dbs.ts —— Geo & IP DBs 更新引擎：配置加载、到期判断、抓取、计数、KV 写入、D1 状态、运行锁。
// 无 API/UI/cron 接线（由 Task 5/6 接入）。只保留最新一份原始文件在 KV `ipdb:raw:<id>`；
// 失败时保留上一份 KV 数据与 last_success_at，只更新 D1 状态。
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../types";
import {
  IP_DB_SOURCES,
  normalizeIpDbSettings,
  type IpDbCadence,
  type IpDbSettings,
  type IpDbSource,
  type IpDbSourceSetting,
} from "../../shared/ip-db-sources";
import { parseSettingsValue } from "./settings";
import { readIpDbStates, writeIpDbState, type IpDbState } from "./ip-db-state";
import { batchInsertAdminLogs, type AdminLogEntry } from "./admin-logs";

const LOCK_KEY = "ipdb:lock";
const LOCK_TTL_SECONDS = 900;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_ERROR_LENGTH = 512;

export class IpDbLockedError extends Error {
  constructor() {
    super("ipdb update already running");
    this.name = "IpDbLockedError";
  }
}

export interface IpDbUpdateResult {
  id: string;
  status: "ok" | "error" | "skipped";
  httpStatus: number | null;
  bytes: number | null;
  records: number | null;
  sha256: string | null;
  error: string | null;
}

const CADENCE_DAYS: Record<IpDbCadence, number> = { daily: 1, weekly: 7, monthly: 30 };

function truncate(value: string): string {
  return value.length > MAX_ERROR_LENGTH ? value.slice(0, MAX_ERROR_LENGTH) : value;
}

function utcDay(ms: number): string | null {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

/** 读 `app_settings` 的 `ip_dbs`；缺行/JSON 坏/校验失败一律回落默认（不含默认启停，源码目录再 normalize）。 */
export async function loadIpDbConfig(db: D1Database): Promise<IpDbSettings> {
  try {
    const row = await db
      .prepare("SELECT value FROM app_settings WHERE key = ?")
      .bind("ip_dbs")
      .first<{ value: string }>();
    if (!row || typeof row.value !== "string") return normalizeIpDbSettings(null);
    const parsed = parseSettingsValue("ip_dbs", JSON.parse(row.value));
    return normalizeIpDbSettings(parsed);
  } catch {
    return normalizeIpDbSettings(null);
  }
}

function isSourceDue(setting: IpDbSourceSetting, state: IpDbState | undefined, nowMs: number): boolean {
  if (!state || state.lastSuccessAt == null || state.lastSuccessAt === "") return true; // 从未成功 → 到期
  const last = Date.parse(state.lastSuccessAt);
  if (!Number.isFinite(last)) return true;
  return nowMs - last >= CADENCE_DAYS[setting.cadence] * 86_400_000;
}

/**
 * 一次 run 是否应启动：
 * - autoUpdate 关闭 → false；
 * - 当前 UTC 未到配置时刻 → false；
 * - 任一启用源今天已尝试过 → false（每天至多 run 一次，处理误点窗口）；
 * - 至少一个启用源按 cadence 到期 → true。
 */
export function isIpDbRunDue(nowMs: number, config: IpDbSettings, states: Map<string, IpDbState>): boolean {
  if (config.autoUpdate !== true) return false;
  const now = new Date(nowMs);
  const scheduled = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    config.updateHourUtc,
    config.updateMinuteUtc,
  );
  if (nowMs < scheduled) return false;

  const today = utcDay(nowMs);
  const enabled = new Set<string>();
  for (const src of IP_DB_SOURCES) {
    const setting = config.sources[src.id];
    if (setting?.enabled === true) enabled.add(src.id);
  }

  // 已尝试过的启用源（今天）→ 今日已 run，不再重复。
  for (const [stateId, state] of states) {
    if (!enabled.has(stateId)) continue;
    const attempt = state.lastAttemptAt ? Date.parse(state.lastAttemptAt) : NaN;
    if (Number.isFinite(attempt) && utcDay(attempt) === today) return false;
  }

  // 至少一个启用源到期。
  for (const src of IP_DB_SOURCES) {
    if (!enabled.has(src.id)) continue;
    if (isSourceDue(config.sources[src.id], states.get(src.id), nowMs)) return true;
  }
  return false;
}

/** 按 countMode 统计记录数；JSON 解析/形状失败返回 null（不阻断保存）。 */
export function countRecords(body: string, source: IpDbSource): number | null {
  switch (source.countMode) {
    case "lines": {
      let lines = body
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      const commentPrefix = source.commentPrefix;
      if (commentPrefix) lines = lines.filter((line) => !line.startsWith(commentPrefix));
      if (source.hasHeader && lines.length > 0) lines = lines.slice(1);
      return lines.length;
    }
    case "json:prefixes":
    case "json:addresses":
    case "json:oracle-cidrs": {
      try {
        const parsed: unknown = JSON.parse(body);
        const obj = (typeof parsed === "object" && parsed !== null ? parsed : {}) as Record<string, unknown>;
        if (source.countMode === "json:prefixes") {
          return Array.isArray(obj.prefixes) ? obj.prefixes.length : null;
        }
        if (source.countMode === "json:addresses") {
          return Array.isArray(obj.addresses) ? obj.addresses.length : null;
        }
        const regions = obj.regions;
        if (!Array.isArray(regions)) return null;
        let total = 0;
        for (const region of regions) {
          if (typeof region !== "object" || region === null) return null;
          const cidrs = (region as Record<string, unknown>).cidrs;
          if (!Array.isArray(cidrs)) return null;
          total += cidrs.length;
        }
        return total;
      } catch {
        return null;
      }
    }
    default:
      return null;
  }
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function errorName(err: unknown): string {
  if (typeof err === "object" && err !== null && "name" in err) return String((err as { name?: unknown }).name);
  return "";
}

async function writeErrorState(
  env: Env,
  source: IpDbSource,
  prev: IpDbState | undefined,
  nowIso: string,
  message: string,
  httpStatus: number | null,
): Promise<IpDbUpdateResult> {
  const error = truncate(message);
  await writeIpDbState(env.DB, {
    sourceId: source.id,
    status: "error",
    lastAttemptAt: nowIso,
    lastSuccessAt: prev?.lastSuccessAt ?? null,
    etag: prev?.etag ?? null,
    lastModified: prev?.lastModified ?? null,
    bytes: prev?.bytes ?? null,
    records: prev?.records ?? null,
    sha256: prev?.sha256 ?? null,
    httpStatus,
    error,
  });
  return {
    id: source.id,
    status: "error",
    httpStatus,
    bytes: prev?.bytes ?? null,
    records: prev?.records ?? null,
    sha256: prev?.sha256 ?? null,
    error,
  };
}

async function updateOneSource(
  env: Env,
  source: IpDbSource,
  prev: IpDbState | undefined,
  nowIso: string,
): Promise<IpDbUpdateResult> {
  const headers = new Headers();
  if (prev?.etag) headers.set("If-None-Match", prev.etag);
  if (prev?.lastModified) headers.set("If-Modified-Since", prev.lastModified);

  let res: Response;
  try {
    res = await fetch(source.url, { redirect: "follow", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers });
  } catch (err) {
    const message =
      errorName(err) === "AbortError" ? "timeout" : `fetch failed: ${err instanceof Error ? err.message : String(err)}`;
    return writeErrorState(env, source, prev, nowIso, message, null);
  }

  // 最终落点 host 必须在目录白名单内（redirect:"follow" 后检查 response.url）。
  const host = hostOf(res.url);
  if (!host || !source.allowedHosts.includes(host)) {
    return writeErrorState(env, source, prev, nowIso, `host not allowed: ${host || "unknown"}`, null);
  }

  // 304：不写 KV，只刷新尝试/成功时间与 http_status，保留上次数据字段。
  if (res.status === 304) {
    await writeIpDbState(env.DB, {
      sourceId: source.id,
      status: "ok",
      lastAttemptAt: nowIso,
      lastSuccessAt: nowIso,
      etag: prev?.etag ?? null,
      lastModified: prev?.lastModified ?? null,
      bytes: prev?.bytes ?? null,
      records: prev?.records ?? null,
      sha256: prev?.sha256 ?? null,
      httpStatus: 304,
      error: null,
    });
    return {
      id: source.id,
      status: "ok",
      httpStatus: 304,
      bytes: prev?.bytes ?? null,
      records: prev?.records ?? null,
      sha256: prev?.sha256 ?? null,
      error: null,
    };
  }

  if (!res.ok) {
    return writeErrorState(env, source, prev, nowIso, `HTTP ${res.status}`, res.status);
  }

  let buf: ArrayBuffer;
  try {
    buf = await res.arrayBuffer();
  } catch (err) {
    return writeErrorState(
      env,
      source,
      prev,
      nowIso,
      `read failed: ${err instanceof Error ? err.message : String(err)}`,
      null,
    );
  }

  if (buf.byteLength > source.maxBytes) {
    return writeErrorState(
      env,
      source,
      prev,
      nowIso,
      `maxBytes exceeded: ${buf.byteLength} > ${source.maxBytes}`,
      res.status,
    );
  }

  let sha: string;
  try {
    sha = await sha256Hex(new Uint8Array(buf));
  } catch (err) {
    return writeErrorState(
      env,
      source,
      prev,
      nowIso,
      `sha256 failed: ${err instanceof Error ? err.message : String(err)}`,
      res.status,
    );
  }

  const body = new TextDecoder().decode(buf);

  let records: number | null;
  try {
    records = countRecords(body, source);
  } catch {
    records = null;
  }
  const countError = records === null ? "count: malformed body" : null;

  // 仅在下载成功后才覆盖 KV；失败路径不触碰旧值。
  await env.IP_DB_CACHE.put(`ipdb:raw:${source.id}`, body);

  const etag = res.headers.get("etag");
  const lastModified = res.headers.get("last-modified");

  await writeIpDbState(env.DB, {
    sourceId: source.id,
    status: "ok",
    lastAttemptAt: nowIso,
    lastSuccessAt: nowIso,
    etag,
    lastModified,
    bytes: buf.byteLength,
    records,
    sha256: sha,
    httpStatus: res.status,
    error: countError,
  });

  return {
    id: source.id,
    status: "ok",
    httpStatus: res.status,
    bytes: buf.byteLength,
    records,
    sha256: sha,
    error: countError,
  };
}

/**
 * 顺序更新指定源（手动 Update 与 Cron 共用）。锁在 KV（best-effort），
 * 逐源写状态、逐源落 admin_logs；日志失败不阻断 run。
 */
export async function updateIpDbSources(
  env: Env,
  ids: string[],
  opts?: { nowMs?: number },
): Promise<IpDbUpdateResult[]> {
  if (ids.length === 0) return [];
  const nowMs = opts?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const db = env.DB;
  const kv = env.IP_DB_CACHE;

  const runId = crypto.randomUUID();
  if (await kv.get(LOCK_KEY)) throw new IpDbLockedError();
  await kv.put(LOCK_KEY, runId, { expirationTtl: LOCK_TTL_SECONDS });

  try {
    const states = await readIpDbStates(db);
    const results: IpDbUpdateResult[] = [];
    const logEntries: AdminLogEntry[] = [];
    for (const id of ids) {
      const source = IP_DB_SOURCES.find((s) => s.id === id);
      if (!source) {
        results.push({
          id,
          status: "skipped",
          httpStatus: null,
          bytes: null,
          records: null,
          sha256: null,
          error: "unknown source",
        });
        continue;
      }
      const startedAt = Date.now();
      const result = await updateOneSource(env, source, states.get(id), nowIso);
      const latencyMs = Date.now() - startedAt;
      results.push(result);
      logEntries.push({
        category: "ipdb",
        entityType: "source_id",
        entityId: id,
        action: "update",
        status: result.httpStatus ?? undefined,
        error: result.error ?? undefined,
        latencyMs,
        metadata: JSON.stringify({
          sourceId: id,
          bytes: result.bytes,
          sha256Prefix: result.sha256 ? result.sha256.slice(0, 12) : null,
        }),
      });
    }
    try {
      await batchInsertAdminLogs(db, logEntries);
    } catch {
      // 软指标表失败不阻断 run。
    }
    return results;
  } finally {
    try {
      await kv.delete(LOCK_KEY);
    } catch {
      // 删除失败交由 TTL 自动过期。
    }
  }
}

/** Cron 到期入口：读配置+状态；未到期返回 null；否则选启用且到期的源顺序更新。 */
export async function runIpDbUpdatesDue(env: Env, nowMs: number): Promise<IpDbUpdateResult[] | null> {
  const config = await loadIpDbConfig(env.DB);
  const states = await readIpDbStates(env.DB);
  if (!isIpDbRunDue(nowMs, config, states)) return null;
  const ids: string[] = [];
  for (const src of IP_DB_SOURCES) {
    const setting = config.sources[src.id];
    if (setting?.enabled !== true) continue;
    if (isSourceDue(setting, states.get(src.id), nowMs)) ids.push(src.id);
  }
  if (ids.length === 0) return null;
  return updateIpDbSources(env, ids, { nowMs });
}
