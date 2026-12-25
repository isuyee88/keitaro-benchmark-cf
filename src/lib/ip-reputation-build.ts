// ip-reputation-build.ts —— 从 KV 原始文件重建 IP 信誉分桶索引（代际切换）。
// 写序：先写全部数据键 → 最后写 ipdb:idx:gen 指针；旧代键靠 TTL 自动过期，不做显式删除。
import type { Env } from "../types";
import { readKvJson, readKvText, writeKvArrayBuffer, writeKvText } from "../infra/cache";
import { writeD1Buckets, type IpBucketRow } from "./ip-index-d1";
import type { DbLike } from "../infra/db";
import type { IpDbSettings } from "../../shared/ip-db-sources";
import { IP_DB_SOURCES } from "../../shared/ip-db-sources";
import { IP_INDEX_SOURCE_IDS, buildIpIndex, serializeBucket, type BuiltIpIndex } from "./ip-reputation-index";
import {
  IPDB_FLAT_KEY,
  IPDB_FLAT_META_KEY,
  IPDB_FLAT_VERSION_PREFIX,
  buildFlatSnapshot,
  flatSnapshotMeta,
  serializeFlatSnapshot,
} from "./ip-reputation-flat";
import {
  IPDB_FLAT_BINARY_KEY,
  IPDB_FLAT_BINARY_VERSION_PREFIX,
  encodeFlatSnapshotBinary,
} from "./ip-reputation-flat-binary";

// #IPDB-Flat（方案 C）：周更 + 可接受陈旧窗口=周；索引/快照/指针 TTL 放宽到 30 天（keep-last-good），
// 避免 7 天 TTL 与周更周期贴死导致重建稍延迟就整代失效。写序仍为「数据键 → 扁平快照 → 指针最后」。
const INDEX_TTL_SECONDS = 30 * 86_400;
const WRITE_CONCURRENCY = 25;

/** 重建入参：KV 必选；DB 可选（存在时双写 D1 索引表）。 */
type RebuildEnv = Pick<Env, "IP_DB_CACHE"> & { DB?: DbLike | null };

/** 原始文件读取失败：整轮作废，绝不发布半套索引。 */
export class IpIndexReadError extends Error {
  constructor() {
    super("ip index build aborted: raw source read failed");
    this.name = "IpIndexReadError";
  }
}

/** 启用了可索引源却编译出 0 条：不发布空索引（否则所有 IP 会被误判为 clean）。 */
export class IpIndexEmptyError extends Error {
  constructor() {
    super("ip index build refused: enabled sources produced no entries");
    this.name = "IpIndexEmptyError";
  }
}

export interface IpIndexBuildResult {
  generation: string;
  builtAt: string;
  keysWritten: number;
  sources: Record<string, number>;
  buckets: { v4: number; v6: number };
  /** #IPDB-Flat：本次写入的扁平快照键数（fixed + versioned + meta）。 */
  flatKeysWritten: number;
  /** #IPDB-Flat：扁平快照字节数。 */
  flatBytes: number;
  /** 双写 D1 成功行数；未启用 DB 或 D1 失败时为 0（KV 照常发布）。 */
  d1Written: number;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function generationToken(nowMs: number): string {
  const random = crypto.getRandomValues(new Uint8Array(4));
  const suffix = [...random].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${nowMs.toString(36)}-${suffix}`;
}

/**
 * 重建索引。只编译 settings 中启用的源；原始文件缺失的源跳过。
 * 索引完全由派生数据构成，失败时保留旧代指针不变。
 */
async function readRawSourcesStrict(
  kv: Env["IP_DB_CACHE"],
  enabledIds: readonly string[],
): Promise<Map<string, string>> {
  const raw = new Map<string, string>();
  let readFailed = false;
  await Promise.all(
    enabledIds.map(async (id) => {
      let readErr = false;
      const body = await readKvText(
        {
          get: async (k: string) => {
            try {
              return await kv.get(k);
            } catch {
              readErr = true;
              throw new Error("kv read failed");
            }
          },
          put: kv.put?.bind(kv) ?? (async () => {}),
          delete: kv.delete?.bind(kv) ?? (async () => {}),
        },
        `ipdb:raw:${id}`,
      );
      if (readErr) {
        readFailed = true;
        return;
      }
      if (typeof body === "string" && body) raw.set(id, body);
    }),
  );
  if (readFailed) throw new IpIndexReadError();
  return raw;
}

/** 从重建 records 里筛出 v4/v6 桶（ASN/meta 键不落 D1）。 */
function toD1RowsFromRecords(
  generation: string,
  records: ReadonlyArray<{ key: string; value: string }>,
): IpBucketRow[] {
  const prefix = `ipdb:idx:${generation}:`;
  const rows: IpBucketRow[] = [];
  for (const record of records) {
    const rest = record.key.startsWith(prefix) ? record.key.slice(prefix.length) : "";
    const family = rest.startsWith("v4:") ? ("v4" as const) : rest.startsWith("v6:") ? ("v6" as const) : null;
    if (!family) continue;
    const bucket = rest.slice(3);
    if (!bucket || bucket.includes(":")) continue;
    rows.push({ family, bucket, payload: record.value });
  }
  return rows;
}

/**
 * 双写 D1（幂等）。失败仅告警、返回 0，不阻断 KV 发布——
 * 读侧 D1 缺行/坏 JSON 会回退 KV，「缓存故障不把不可服务置成可服务」。
 */
async function dualWriteD1Buckets(
  env: RebuildEnv,
  generation: string,
  records: ReadonlyArray<{ key: string; value: string }>,
): Promise<number> {
  if (!env.DB) return 0;
  const rows = toD1RowsFromRecords(generation, records);
  try {
    const outcome = await writeD1Buckets(env.DB, generation, rows);
    return outcome.written;
  } catch (error) {
    console.warn({
      event: "ipdb_d1_dualwrite_failed",
      generation,
      buckets: rows.length,
      error: error instanceof Error ? error.message : String(error),
    });
    return 0;
  }
}

/** #IPDB-Flat（#1899 Stage 1）：写 v4 二进制主快照 + v3 JSON 兼容快照 + 小 meta；失败抛错 → 指针不切换。 */
async function publishFlatSnapshot(
  env: Pick<Env, "IP_DB_CACHE">,
  index: BuiltIpIndex,
  generation: string,
  builtAt: string,
): Promise<{ keys: number; bytes: number }> {
  const flatSnapshot = buildFlatSnapshot(index, { generation, builtAt });
  const flatRaw = serializeFlatSnapshot(flatSnapshot);
  const flatBin = encodeFlatSnapshotBinary(flatSnapshot);
  const results = await Promise.all([
    writeKvArrayBuffer(env.IP_DB_CACHE, IPDB_FLAT_BINARY_KEY, flatBin, INDEX_TTL_SECONDS),
    writeKvArrayBuffer(env.IP_DB_CACHE, `${IPDB_FLAT_BINARY_VERSION_PREFIX}${generation}`, flatBin, INDEX_TTL_SECONDS),
    writeKvText(env.IP_DB_CACHE, IPDB_FLAT_KEY, flatRaw, INDEX_TTL_SECONDS),
    writeKvText(env.IP_DB_CACHE, `${IPDB_FLAT_VERSION_PREFIX}${generation}`, flatRaw, INDEX_TTL_SECONDS),
    writeKvText(
      env.IP_DB_CACHE,
      IPDB_FLAT_META_KEY,
      JSON.stringify({ ...flatSnapshotMeta(flatSnapshot), bytes: flatRaw.length, binBytes: flatBin.byteLength }),
      INDEX_TTL_SECONDS,
    ),
  ]);
  if (results.some((ok) => !ok)) throw new Error("kv put failed: flat ip snapshot");
  return { keys: 5, bytes: flatBin.byteLength };
}

export async function rebuildIpReputationIndex(
  env: RebuildEnv,
  config: IpDbSettings,
  opts: { nowMs?: number; generation?: string } = {},
): Promise<IpIndexBuildResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const enabledIds = IP_DB_SOURCES.filter((source) => config.sources[source.id]?.enabled === true).map(
    (source) => source.id,
  );
  const raw = await readRawSourcesStrict(env.IP_DB_CACHE, enabledIds);

  const index = buildIpIndex(raw, enabledIds);
  const indexedEnabled = enabledIds.filter((id) => IP_INDEX_SOURCE_IDS.includes(id));
  const compiled =
    Object.values(index.counts).reduce((sum, value) => sum + value, 0) +
    index.asn.hosting.length +
    index.asn.vpn.length;
  if (indexedEnabled.length > 0 && compiled === 0) throw new IpIndexEmptyError();
  const generation = opts.generation ?? generationToken(nowMs);
  const builtAt = new Date(nowMs).toISOString();

  const records: Array<{ key: string; value: string }> = [];
  for (const [bucket, entries] of index.v4) {
    records.push({ key: `ipdb:idx:${generation}:v4:${bucket}`, value: serializeBucket(entries) });
  }
  for (const [bucket, entries] of index.v6) {
    records.push({ key: `ipdb:idx:${generation}:v6:${bucket}`, value: serializeBucket(entries) });
  }
  for (const kind of ["hosting", "vpn"] as const) {
    if (index.asn[kind].length)
      records.push({ key: `ipdb:idx:${generation}:asn:${kind}`, value: JSON.stringify(index.asn[kind]) });
  }
  if (Object.keys(index.asn.mobileCarrier).length > 0) {
    records.push({
      key: `ipdb:idx:${generation}:asn:mobile-carrier`,
      value: JSON.stringify(index.asn.mobileCarrier),
    });
  }
  const meta = {
    version: 2,
    generation,
    builtAt,
    complete: true,
    sources: index.counts,
    buckets: { v4: index.v4.size, v6: index.v6.size },
    omittedShortV6: index.omittedShortV6,
  };
  records.push({ key: `ipdb:idx:${generation}:meta`, value: JSON.stringify(meta) });

  for (const batch of chunk(records, WRITE_CONCURRENCY)) {
    await Promise.all(
      batch.map(async (record) => {
        const ok = await writeKvText(env.IP_DB_CACHE, record.key, record.value, INDEX_TTL_SECONDS);
        if (!ok) throw new Error(`kv put failed: ${record.key}`);
      }),
    );
  }
  // #IPDB-Flat（方案 C）：编译并写扁平快照（isolate 内存二分匹配 + 分层缓存/SWR 的 origin）。
  const flatPublished = await publishFlatSnapshot(env, index, generation, builtAt);

  // 双写 D1：把 v4/v6 桶（ASN/meta 键不落 D1，读侧 ASN 走 Flagship/KV）写入 ip_index_buckets。
  // D1 失败不阻断索引发布（KV 指针照常切）。
  const d1Written = await dualWriteD1Buckets(env, generation, records);
  // 指针最后写，并与数据同 TTL：过期后代际整体失效（读取方回落 unclassified），不会指向已过期数据。
  const genOk = await writeKvText(env.IP_DB_CACHE, "ipdb:idx:gen", generation, INDEX_TTL_SECONDS);
  if (!genOk) throw new Error("kv put failed: ipdb:idx:gen");

  return {
    generation,
    builtAt,
    keysWritten: records.length,
    sources: index.counts,
    buckets: { v4: index.v4.size, v6: index.v6.size },
    flatKeysWritten: flatPublished.keys,
    flatBytes: flatPublished.bytes,
    d1Written,
  };
}

export interface IpIndexStatus {
  generation: string | null;
  builtAt: string | null;
  sources: Record<string, number> | null;
  buckets: { v4: number; v6: number } | null;
}

/** 读取当前代际状态（管理 API/页面用；缺代际返回 null 字段）。 */
export async function readIpIndexStatus(env: Pick<Env, "IP_DB_CACHE">): Promise<IpIndexStatus> {
  const generation = await readKvText(env.IP_DB_CACHE, "ipdb:idx:gen");
  if (!generation) return { generation: null, builtAt: null, sources: null, buckets: null };
  const parsed = await readKvJson<{ builtAt?: unknown; sources?: unknown; buckets?: unknown }>(
    env.IP_DB_CACHE,
    `ipdb:idx:${generation}:meta`,
  );
  if (!parsed) return { generation, builtAt: null, sources: null, buckets: null };
  return {
    generation,
    builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : null,
    sources: parsed.sources && typeof parsed.sources === "object" ? (parsed.sources as Record<string, number>) : null,
    buckets:
      parsed.buckets && typeof parsed.buckets === "object" ? (parsed.buckets as { v4: number; v6: number }) : null,
  };
}
