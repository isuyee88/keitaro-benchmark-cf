import { describe, expect, it } from "vitest";
import { IpdbSnapshot, IPDB_SNAPSHOT_PATH } from "./ipdb-snapshot";
import { IPDB_FLAT_KEY, buildFlatSnapshot, serializeFlatSnapshot } from "../lib/ip-reputation-flat";
import { buildIpIndex } from "../lib/ip-reputation-index";

class MemoryKV {
  readonly values = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.values.get(key) ?? null;
  }
  async put(key: string, value: string): Promise<void> {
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

describe("IpdbSnapshot entrypoint (Workers Caching origin)", () => {
  it("returns the flat snapshot with public max-age + stale-while-revalidate headers and content-length", async () => {
    const kv = new MemoryKV();
    const raw = rawSnapshot();
    kv.values.set(IPDB_FLAT_KEY, raw);
    const response = await makeEntrypoint(kv).fetch(new Request(`https://internal${IPDB_SNAPSHOT_PATH}`));
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(raw);
    expect(response.headers.get("cache-control")).toBe("public, max-age=86400, stale-while-revalidate=604800");
    expect(response.headers.get("content-length")).toBe(String(new TextEncoder().encode(raw).byteLength));
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("returns 503 no-store when the snapshot is missing/corrupt (click path falls back to buckets)", async () => {
    const kv = new MemoryKV();
    const empty = await makeEntrypoint(kv).fetch(new Request(`https://internal${IPDB_SNAPSHOT_PATH}`));
    expect(empty.status).toBe(503);
    expect(empty.headers.get("cache-control")).toBe("no-store");

    kv.values.set(IPDB_FLAT_KEY, "{bad json");
    const corrupt = await makeEntrypoint(kv).fetch(new Request(`https://internal${IPDB_SNAPSHOT_PATH}`));
    expect(corrupt.status).toBe(503);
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
