/**
 * src/lib/ip-index-d1.ts —— IP 信誉分桶索引的 D1 读写唯一入口。
 *
 * 为什么：IP 索引存 KV，低流量下每个 colo 首桶都可能回 KV 中心（~143–203ms），
 * 是 302 P95 尾部主因之一。D1 全局读复制（read_replication=auto）自动在多区域建只读副本，
 * 点击热路径经 hotPathSession（first-unconstrained）就近副本读，替代跨区 KV 往返。
 *
 * 写入侧：rebuildIpReputationIndex 在写 KV 的同时双写本表（同一代际、幂等 INSERT ... ON CONFLICT），
 * 保证 KV 指针切代与 D1 数据同源；存量代际由 ops/scripts/dev/ipdb-to-d1.mjs 一次性回填。
 *
 * 所有访问都走 src/infra/db 门面（AGENTS §3.1），不出现裸 .prepare()。
 */
import { executeBatch, hotPathSession, prepareStmt, queryOne } from "../infra/db";
import type { DbLike } from "../infra/db";

export type IpIndexFamily = "v4" | "v6";

export interface IpBucketRow {
  family: IpIndexFamily;
  bucket: string;
  payload: string;
}

/**
 * 批量写 D1 桶（幂等：同 (generation,family,bucket) 再次写入不覆盖）。
 * 返回本批实际新增行数。D1 不可用时抛错（由调用方决定阻断/告警）。
 */
export async function writeD1Buckets(
  db: DbLike,
  generation: string,
  rows: readonly IpBucketRow[],
): Promise<{ written: number }> {
  if (rows.length === 0) return { written: 0 };
  const statements = rows.map((row) =>
    prepareStmt(
      db,
      "INSERT INTO ip_index_buckets (generation, family, bucket, payload) VALUES (?, ?, ?, ?) ON CONFLICT(generation, family, bucket) DO NOTHING",
      [generation, row.family, row.bucket, row.payload],
    ),
  );
  const results = await executeBatch(db, statements);
  // D1 batch 逐条 meta.changes；ON CONFLICT DO NOTHING 时 changes=0（重复行）。
  const written = results.reduce((sum, res) => sum + Number(res.meta?.changes ?? 0), 0);
  return { written };
}

/**
 * 读一个桶的 payload（经就近副本会话）。
 * 无行 / 读失败返回 null（调用方据此回退 KV 路径）。
 * 注意：读失败会被读侧 catch 成 null；调用方不得把 null 当成「该桶为空 = clean」。
 */
export async function readD1Bucket(
  db: DbLike,
  generation: string,
  family: IpIndexFamily,
  bucket: string,
): Promise<string | null> {
  const session = hotPathSession(db, "replica");
  const row = await queryOne<{ payload: string }>(
    session,
    "SELECT payload FROM ip_index_buckets WHERE generation = ? AND family = ? AND bucket = ?",
    [generation, family, bucket],
  );
  return row?.payload ?? null;
}
