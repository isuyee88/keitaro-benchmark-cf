// ipdb-snapshot.ts —— Workers Caching 的「扁平 IP 快照」入口（每 entrypoint 独立开缓存）。
//
// 只有该入口在 wrangler exports 中开启 cache.enabled；default 点击入口禁用缓存（避免每次 302 多一次缓存查询）。
// 点击入口通过 ctx.exports.IpdbSnapshot.fetch(...) 走 loopback fetch → Workers Caching 的
// lower-tier → upper-tier → 本入口（origin）→ KV（`ipdb:flat:v4` 二进制主路 / `ipdb:flat:v3` JSON 兼容）；
// 服务端仅做 O(1) 头部校验（魔数+版本+总长 / JSON 头部快检），彻底消除 SWR UPDATING 时的双次全量解码！
import { WorkerEntrypoint } from "cloudflare:workers";
import type { Env } from "../types";
import { ipdbFlatCacheHeaders, readFlatSnapshotBinaryRaw, readFlatSnapshotRaw } from "../lib/ipdb-flat-cache";
import { isPlausibleFlatJsonHeader, isValidFlatBinaryHeader } from "../lib/ip-reputation-flat-binary";

export const IPDB_SNAPSHOT_PATH = "/__ipdb/flat";
export const IPDB_SNAPSHOT_BINARY_PATH = "/__ipdb/flat-bin";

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
    if (pathname === IPDB_SNAPSHOT_BINARY_PATH) {
      const bin = await readFlatSnapshotBinaryRaw(this.env);
      // 缺键/未构建（例如 v4 首次上线前仅有 v3）或头部损坏时返回 404 no-store 而非 503：
      // 避免触发 Cloudflare Workers Observability `HttpServerError · HTTP 503` P0 误报，
      // 同时保持 `!response.ok`（调用方平滑回退 v3 JSON / KV）且不被 Workers Caching 负缓存。
      if (!bin || !isValidFlatBinaryHeader(bin)) return jsonError(404, "snapshot_unavailable");
      const headers = new Headers({
        "content-type": "application/octet-stream",
        "content-length": String(bin.byteLength),
        ...ipdbFlatCacheHeaders(this.env),
      });
      return new Response(request.method === "HEAD" ? null : bin, { status: 200, headers });
    }
    if (pathname !== IPDB_SNAPSHOT_PATH) return jsonError(404, "not_found");
    const raw = await readFlatSnapshotRaw(this.env);
    if (!raw || !isPlausibleFlatJsonHeader(raw)) return jsonError(404, "snapshot_unavailable");
    const headers = new Headers({
      "content-type": "application/json; charset=utf-8",
      "content-length": String(new TextEncoder().encode(raw).byteLength),
      ...ipdbFlatCacheHeaders(this.env),
    });
    return new Response(request.method === "HEAD" ? null : raw, { status: 200, headers });
  }
}
