// ip-dbs.ts —— Geo & IP DBs 更新引擎：配置加载、到期判断、抓取、计数、KV 写入、D1 状态、运行锁。
// 无 API/UI/cron 接线（由 Task 5/6 接入）。只保留最新一份原始文件在 KV `ipdb:raw:<id>`；
// 失败时保留上一份 KV 数据与 last_success_at，只更新 D1 状态。
import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../types";
import { executeSql, queryOne } from "../infra/db";
import { writeKvText } from "../infra/cache";
import {
  IP_DB_SOURCES,
  splitCsvRow,
  normalizeIpDbSettings,
  type IpDbCadence,
  type IpDbSettings,
  type IpDbSource,
  type IpDbSourceSetting,
} from "../../shared/ip-db-sources";
import { parseSettingsValue } from "./settings";
import { readIpDbStates, writeIpDbState, type IpDbState } from "./ip-db-state";
import { batchInsertAdminLogs, type AdminLogEntry } from "./admin-logs";
import { rebuildIpReputationIndex } from "./ip-reputation-build";

const LOCK_KEY = "ipdb:lock";
const LOCK_TTL_SECONDS = 900;
const LOCK_TTL_MS = LOCK_TTL_SECONDS * 1000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_ERROR_LENGTH = 512;
/** 单次 run 预算（spec §10.4）；可用 opts 覆盖便于测试。 */
const DEFAULT_RUN_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_RUN_MAX_MS = 60_000;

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

export interface IpDbUpdateOptions {
  /** 状态时间戳基准（默认 Date.now）。 */
  nowMs?: number;
  /** 注入式墙钟（默认 Date.now 每次调用取当前时间），仅用于 60s run 预算与测试。 */
  now?: () => number;
  /** 单次 run 累计下载字节预算（默认 10 MB）。 */
  maxRunBytes?: number;
  /** 单次 run 墙钟预算（默认 60s）。 */
  maxRunMs?: number;
}

// cadence → 天数。monthly 用 30 天近似（仅影响默认关闭的 iplogs-countries，无可可靠的真实月长）。
const CADENCE_DAYS: Record<IpDbCadence, number> = { daily: 1, weekly: 7, monthly: 30 };

/** 单源超出 maxBytes（Content-Length 预检或流式累计）时抛出。 */
class BodyTooLargeError extends Error {
  constructor(
    public readonly received: number,
    public readonly limit: number,
  ) {
    super(`maxBytes exceeded: ${received} > ${limit}`);
    this.name = "BodyTooLargeError";
  }
}

function truncate(value: string): string {
  return value.length > MAX_ERROR_LENGTH ? value.slice(0, MAX_ERROR_LENGTH) : value;
}

function utcDay(ms: number): string | null {
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function errorName(err: unknown): string {
  if (typeof err === "object" && err !== null && "name" in err) return String((err as { name?: unknown }).name);
  return "";
}

function fmtErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** AbortSignal.timeout 在 Workers/Node 分别以 AbortError / TimeoutError 抛出，都记为超时。 */
function isTimeout(err: unknown): boolean {
  const name = errorName(err);
  return name === "AbortError" || name === "TimeoutError";
}

/** 读 `app_settings` 的 `ip_dbs`；缺行/JSON 坏/校验失败一律回落默认（源码目录再 normalize）。 */
export async function loadIpDbConfig(db: D1Database): Promise<IpDbSettings> {
  try {
    const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = ?", ["ip_dbs"]);
    if (!row || typeof row.value !== "string") return normalizeIpDbSettings(null);
    const parsed = parseSettingsValue("ip_dbs", JSON.parse(row.value));
    return normalizeIpDbSettings(parsed);
  } catch {
    return normalizeIpDbSettings(null);
  }
}

/** 按 cadence 判断单源是否到期：从未成功 → 到期；否则 now - last_success_at >= cadence 天数。 */
function isSourceDue(setting: IpDbSourceSetting, state: IpDbState | undefined, nowMs: number): boolean {
  if (!state || state.lastSuccessAt == null || state.lastSuccessAt === "") return true;
  const last = Date.parse(state.lastSuccessAt);
  if (!Number.isFinite(last)) return true;
  return nowMs - last >= CADENCE_DAYS[setting.cadence] * 86_400_000;
}

/** 单源可入选（run 内部选择）：启用 && 今天未尝试过 && 按 cadence 到期。手动更新只写 last_attempt_at，不阻塞其它源。 */
function isSourceEligible(setting: IpDbSourceSetting, state: IpDbState | undefined, nowMs: number): boolean {
  const today = utcDay(nowMs);
  if (state?.lastAttemptAt) {
    const attempt = Date.parse(state.lastAttemptAt);
    if (Number.isFinite(attempt) && utcDay(attempt) === today) return false;
  }
  return isSourceDue(setting, state, nowMs);
}

/**
 * run 级是否到期：仅 `autoUpdate===true` 且当前 UTC >= 配置时刻。
 * “今天已尝试/到期”等判定在 `runIpDbUpdatesDue` 里按单源做（手动更新不得压制其他源）。
 */
export function isIpDbRunDue(nowMs: number, config: IpDbSettings): boolean {
  if (config.autoUpdate !== true) return false;
  const now = new Date(nowMs);
  const scheduled = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    config.updateHourUtc,
    config.updateMinuteUtc,
  );
  return nowMs >= scheduled;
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
    case "mullvad-active": {
      let lines = body
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (source.hasHeader && lines.length > 0) lines = lines.slice(1);
      // CSV 列：hostname,country_code,country,city,ipv4,ipv6,provider,type,active,owned
      return lines.filter((line) => splitCsvRow(line)[8]?.trim() === "1").length;
    }
    case "json:prefixes":
    case "json:addresses":
    case "json:providers":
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
        if (source.countMode === "json:providers") {
          return Array.isArray(obj.providers) ? obj.providers.length : null;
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

/**
 * 限长读体：Content-Length 预检超限立即失败（不读体）；否则流式读，累计超 maxBytes 即 cancel。
 * 不 `arrayBuffer()`（避免把超限体整体读进内存）。
 */
async function readBodyLimited(res: Response, maxBytes: number): Promise<ArrayBuffer> {
  const lenHeader = res.headers.get("content-length");
  if (lenHeader != null) {
    const len = Number(lenHeader);
    if (Number.isFinite(len) && len > maxBytes) throw new BodyTooLargeError(len, maxBytes);
  }
  const reader = res.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLargeError(total, maxBytes);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out.buffer;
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
    const message = isTimeout(err) ? "timeout" : `fetch failed: ${fmtErr(err)}`;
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
    buf = await readBodyLimited(res, source.maxBytes);
  } catch (err) {
    if (err instanceof BodyTooLargeError) return writeErrorState(env, source, prev, nowIso, err.message, res.status);
    const message = isTimeout(err) ? "timeout" : `read failed: ${fmtErr(err)}`;
    return writeErrorState(env, source, prev, nowIso, message, null);
  }

  let sha: string;
  try {
    sha = await sha256Hex(new Uint8Array(buf));
  } catch (err) {
    return writeErrorState(env, source, prev, nowIso, `sha256 failed: ${fmtErr(err)}`, res.status);
  }

  const body = new TextDecoder().decode(buf);

  let records: number | null;
  try {
    records = countRecords(body, source);
  } catch {
    records = null;
  }
  const countError = records === null ? "count: malformed body" : null;

  // 仅在下载成功后才覆盖 KV；KV 写失败只标记该源 error，不阻断 run 的其它源。
  try {
    let putErr: unknown = null;
    const ok = await writeKvText(
      {
        get: env.IP_DB_CACHE.get.bind(env.IP_DB_CACHE),
        put: async (k: string, v: string, opts?: { expirationTtl?: number }) => {
          try {
            await env.IP_DB_CACHE.put(k, v, opts);
          } catch (err) {
            putErr = err;
            throw err;
          }
        },
        delete: env.IP_DB_CACHE.delete?.bind(env.IP_DB_CACHE) ?? (async () => {}),
      },
      `ipdb:raw:${source.id}`,
      body,
    );
    if (!ok) {
      throw putErr ?? new Error("kv put failed");
    }
  } catch (err) {
    return writeErrorState(env, source, prev, nowIso, `kv put failed: ${fmtErr(err)}`, res.status);
  }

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

export async function isIpDbLocked(db: D1Database, nowMs = Date.now()): Promise<boolean> {
  const row = await queryOne<{ locked: number }>(
    db,
    `SELECT 1 AS locked FROM app_meta
       WHERE key = ?
         AND json_valid(value) = 1
         AND COALESCE(CAST(json_extract(value, '$.expiresAt') AS INTEGER), 0) > ?`,
    [LOCK_KEY, nowMs],
  );
  return row !== null;
}

/**
 * 顺序更新指定源（手动 Update 与 Cron 共用）。锁在 D1 `app_meta`（原子条件写），
 * 逐源写状态、逐源落 admin_logs；日志失败不阻断 run。
 * 单次 run 受字节/墙钟预算约束：预算耗尽后剩余源记为 skipped（error="run budget exceeded"），
 * 不发起 fetch、不写状态/KV。
 */
export async function updateIpDbSources(
  env: Env,
  ids: string[],
  opts: IpDbUpdateOptions = {},
): Promise<IpDbUpdateResult[]> {
  if (ids.length === 0) return [];
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const db = env.DB;
  const clock = opts.now ?? (() => Date.now());
  const maxRunBytes = opts.maxRunBytes ?? DEFAULT_RUN_MAX_BYTES;
  const maxRunMs = opts.maxRunMs ?? DEFAULT_RUN_MAX_MS;

  const runId = crypto.randomUUID();
  const lockValue = JSON.stringify({ runId, expiresAt: nowMs + LOCK_TTL_MS });
  const lockResult = await executeSql(
    db,
    `INSERT INTO app_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value
       WHERE json_valid(app_meta.value) = 0
          OR COALESCE(CAST(json_extract(app_meta.value, '$.expiresAt') AS INTEGER), 0) <= ?`,
    [LOCK_KEY, lockValue, nowMs],
  );
  if (lockResult.changes !== 1) throw new IpDbLockedError();

  try {
    const states = await readIpDbStates(db);
    const results: IpDbUpdateResult[] = [];
    const logEntries: AdminLogEntry[] = [];
    const startedAt = clock();
    let totalBytes = 0;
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
      if (totalBytes >= maxRunBytes || clock() - startedAt >= maxRunMs) {
        results.push({
          id,
          status: "skipped",
          httpStatus: null,
          bytes: null,
          records: null,
          sha256: null,
          error: "run budget exceeded",
        });
        continue;
      }
      const startedSourceAt = Date.now();
      const result = await updateOneSource(env, source, states.get(id), nowIso);
      const latencyMs = Date.now() - startedSourceAt;
      // 只累计真实下载的字节（200 成功）；304/error/skipped 不占预算。
      totalBytes += result.status === "ok" && result.httpStatus === 200 ? (result.bytes ?? 0) : 0;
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
    // IP 信誉开启时，下载成功后重建分桶索引（派生数据；失败保留旧代，不影响抓取结果）。
    if (results.some((result) => result.status === "ok" && result.httpStatus === 200)) {
      try {
        if (await ipReputationEnabled(db)) {
          await rebuildIpReputationIndex(env, await loadIpDbConfig(db));
        }
      } catch {
        // 索引重建失败可重试；抓取与状态写入已提交。
      }
    }
    return results;
  } finally {
    try {
      await executeSql(db, "DELETE FROM app_meta WHERE key = ? AND json_extract(value, '$.runId') = ?", [
        LOCK_KEY,
        runId,
      ]);
    } catch {
      // 删除失败交由 TTL 自动过期。
    }
  }
}

/** 读取 ip_reputation.enabled（仅用于决定下载后是否重建索引；坏值按 false）。 */
async function ipReputationEnabled(db: D1Database): Promise<boolean> {
  try {
    const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = ?", [
      "ip_reputation",
    ]);
    if (!row || typeof row.value !== "string") return false;
    return parseSettingsValue("ip_reputation", JSON.parse(row.value)).enabled === true;
  } catch {
    return false;
  }
}

/** Cron 到期入口：run 级到期 → 选启用且到期的源（手动更新不压制其他源）→ 顺序更新。 */
export async function runIpDbUpdatesDue(env: Env, nowMs: number): Promise<IpDbUpdateResult[] | null> {
  const config = await loadIpDbConfig(env.DB);
  if (!isIpDbRunDue(nowMs, config)) return null;
  const states = await readIpDbStates(env.DB);
  const ids: string[] = [];
  for (const src of IP_DB_SOURCES) {
    const setting = config.sources[src.id];
    if (setting?.enabled !== true) continue;
    if (isSourceEligible(setting, states.get(src.id), nowMs)) ids.push(src.id);
  }
  if (ids.length === 0) return null;
  return updateIpDbSources(env, ids, { nowMs });
}
