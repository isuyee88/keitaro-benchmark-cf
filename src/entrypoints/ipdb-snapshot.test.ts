import { describe, expect, it, vi } from "vitest";
import { IpdbSnapshot, IPDB_SNAPSHOT_BINARY_PATH, IPDB_SNAPSHOT_PATH } from "./ipdb-snapshot";
import * as ipReputationFlat from "../lib/ip-reputation-flat";
import { IPDB_FLAT_KEY, buildFlatSnapshot, serializeFlatSnapshot } from "../lib/ip-reputation-flat";
import {
  IPDB_FLAT_BINARY_KEY,
  decodeFlatSnapshotBinary,
  encodeFlatSnapshotBinary,
} from "../lib/ip-reputation-flat-binary";
import { buildIpIndex } from "../lib/ip-reputation-index";

class MemoryKV {
  readonly values = new Map<string, string | ArrayBuffer>();
  async get(key: string, options?: { type?: string }): Promise<string | ArrayBuffer | null> {
    const value = this.values.get(key);
    if (value === undefined) return null;
    if (options?.type === "arrayBuffer") return value instanceof ArrayBuffer ? value : null;
    return typeof value === "string" ? value : null;
  }
  async put(key: string, value: string | ArrayBuffer): Promise<void> {
    this.values.set(key, value);
  }
}

function makeEntrypoint(kv: MemoryKV): IpdbSnapshot {
  const env = { IP_DB_CACHE: kv as never, CLICK_CONFIG_KV_CACHE_TTL_SEC: "86400" };
  // WorkerEntrypoint 构造由 workerd 提供；单测直接绑定 this.env，只验证 fetch 逻辑。
  const instance = Object.create(IpdbSnapshot.prototype) as IpdbSnapshot & { env: typeof env };
  Object.defineProperty(instance, "env", { value: env, configurable: true });
  return instance;
}

function rawSnapshot(generation = "g1", builtAt = "2026-12-15T00:00:00.000Z"): string {
  return serializeFlatSnapshot(buildFlatSnapshot(buildIpIndex(new Map(), []), { generation, builtAt }));
}

function binarySnapshot(generation = "g1", builtAt = "2026-12-15T00:00:00.000Z"): ArrayBuffer {
  return encodeFlatSnapshotBinary(buildFlatSnapshot(buildIpIndex(new Map(), []), { generation, builtAt }));
}

describe("IpdbSnapshot entrypoint (Workers Caching origin)", () => {
  it("returns the v4 binary snapshot on /__ipdb/flat-bin with octet-stream and content-length", async () => {
    const kv = new MemoryKV();
    const bin = binarySnapshot("bin-g1");
    kv.values.set(IPDB_FLAT_BINARY_KEY, bin);
    const response = await makeEntrypoint(kv).fetch(new Request(`https://internal${IPDB_SNAPSHOT_BINARY_PATH}`));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400, stale-while-revalidate=604800");
    expect(response.headers.get("content-length")).toBe(String(bin.byteLength));
    expect(response.headers.get("set-cookie")).toBeNull();
    const decoded = decodeFlatSnapshotBinary(await response.arrayBuffer());
    expect(decoded?.generation).toBe("bin-g1");

    const head = await makeEntrypoint(kv).fetch(
      new Request(`https://internal${IPDB_SNAPSHOT_BINARY_PATH}`, { method: "HEAD" }),
    );
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(bin.byteLength));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
  });

  it("returns 404 no-store on /__ipdb/flat-bin when binary snapshot is missing, truncated, or bad magic", async () => {
    const kv = new MemoryKV();
    const ep = makeEntrypoint(kv);
    const missing = await ep.fetch(new Request(`https://internal${IPDB_SNAPSHOT_BINARY_PATH}`));
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("no-store");
    expect(await missing.json()).toEqual({ ok: false, error: "snapshot_unavailable" });

    kv.values.set(IPDB_FLAT_BINARY_KEY, new Uint8Array([0, 1, 2, 3]).buffer);
    const bad = await ep.fetch(new Request(`https://internal${IPDB_SNAPSHOT_BINARY_PATH}`));
    expect(bad.status).toBe(404);
    expect(bad.headers.get("cache-control")).toBe("no-store");

    const bin = binarySnapshot("trunc-g1");
    kv.values.set(IPDB_FLAT_BINARY_KEY, bin.slice(0, bin.byteLength - 4));
    const truncated = await ep.fetch(new Request(`https://internal${IPDB_SNAPSHOT_BINARY_PATH}`));
    expect(truncated.status).toBe(404);
    expect(truncated.headers.get("cache-control")).toBe("no-store");
  });

  it("returns the flat JSON snapshot using O(1) header check without full decodeFlatSnapshot", async () => {
    const decodeSpy = vi.spyOn(ipReputationFlat, "decodeFlatSnapshot");
    const kv = new MemoryKV();
    const raw = rawSnapshot();
    kv.values.set(IPDB_FLAT_KEY, raw);
    const response = await makeEntrypoint(kv).fetch(new Request(`https://internal${IPDB_SNAPSHOT_PATH}`));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(raw);
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400, stale-while-revalidate=604800");
    expect(response.headers.get("content-length")).toBe(String(new TextEncoder().encode(raw).byteLength));
    expect(response.headers.get("set-cookie")).toBeNull();
    // 服务端仅做 O(1) 头部快检，不再全量 JSON.parse 整份快照（消除 SWR UPDATING 双次解码）。
    expect(decodeSpy).not.toHaveBeenCalled();
    decodeSpy.mockRestore();
  });

  it("returns 404 no-store when the snapshot is missing/corrupt (click path falls back without 5xx alert)", async () => {
    const kv = new MemoryKV();
    const empty = await makeEntrypoint(kv).fetch(new Request(`https://internal${IPDB_SNAPSHOT_PATH}`));
    expect(empty.status).toBe(404);
    expect(empty.headers.get("cache-control")).toBe("no-store");
    expect(await empty.json()).toEqual({ ok: false, error: "snapshot_unavailable" });

    kv.values.set(IPDB_FLAT_KEY, "{bad json");
    const corrupt = await makeEntrypoint(kv).fetch(new Request(`https://internal${IPDB_SNAPSHOT_PATH}`));
    expect(corrupt.status).toBe(404);
    expect(corrupt.headers.get("cache-control")).toBe("no-store");
  });

  it("only serves GET/HEAD on the internal path", async () => {
    const kv = new MemoryKV();
    kv.values.set(IPDB_FLAT_KEY, rawSnapshot());
    const ep = makeEntrypoint(kv);
    expect((await ep.fetch(new Request(`https://internal${IPDB_SNAPSHOT_PATH}`, { method: "POST" }))).status).toBe(405);
    expect((await ep.fetch(new Request("https://internal/other"))).status).toBe(404);
    const head = await ep.fetch(new Request(`https://internal${IPDB_SNAPSHOT_PATH}`, { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });
});
