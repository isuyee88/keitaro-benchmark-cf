// ipdb-snapshot.ts —— Workers Caching 的「扁平 IP 快照」入口（每 entrypoint 独立开缓存）。
//
// 只有该入口在 wrangler exports 中开启 cache.enabled；default 点击入口禁用缓存（避免每次 302 多一次缓存查询）。
// 点击入口通过 ctx.exports.IpdbSnapshot.fetch(...) 走 loopback fetch → Workers Caching 的
// lower-tier → upper-tier → 本入口（origin）→ KV `ipdb:flat:v3`；冷 colo 首击由 upper-tier 兜底。
// 响应头：Cache-Control: public, max-age=1d, stale-while-revalidate=7d（过期先回旧值后台重验证）。
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "../types";
import { ipdbFlatCacheHeaders, readFlatSnapshotRaw } from "../lib/ipdb-flat-cache";
import { decodeFlatSnapshot } from "../lib/ip-reputation-flat";

export const IPDB_SNAPSHOT_PATH = "/__ipdb/flat";

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ ok: false, error }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

/** 被缓存的快照入口：仅认内部固定路径，GET/HEAD；无 Cookie、无个性化，可公开缓存。 */
export class IpdbSnapshot extends WorkerEntrypoint<Env> {
  async fetch(request: Request): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") return jsonError(405, "method_not_allowed");
    let pathname: string;
    try {
      pathname = new URL(request.url).pathname;
    } catch {
      return jsonError(400, "bad_request");
    }
    if (pathname !== IPDB_SNAPSHOT_PATH) return jsonError(404, "not_found");
    const raw = await readFlatSnapshotRaw(this.env);
    if (!raw || !decodeFlatSnapshot(raw)) return jsonError(503, "snapshot_unavailable");
    const headers = new Headers({
      "content-type": "application/json; charset=utf-8",
      "content-length": String(new TextEncoder().encode(raw).byteLength),
      ...ipdbFlatCacheHeaders(this.env),
    });
    return new Response(request.method === "HEAD" ? null : raw, { status: 200, headers });
  }
}
