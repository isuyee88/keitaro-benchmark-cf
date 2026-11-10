// #236: run the real list routes and migrations with D1's 50-byte LIKE limit.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { app } from "../app";
import { ENTITIES, ENTITY_NAMES, insertEntity, type EntityName } from "../lib/entities";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";
let authorization: string;
let DB: any;
let nativeLikeDb: any;
let nextOffer = 0;

beforeAll(async () => {
  authorization = `Bearer ${(await signJwt("admin", SECRET)).token}`;
});

beforeEach(async () => {
  DB = await createTestD1();
  nativeLikeDb = await createTestD1();
  nextOffer = 0;
  // Delegate matching to a separate native SQLite connection, so the only
  // emulated behavior is workerd's SQLITE_LIMIT_LIKE_PATTERN_LENGTH = 50.
  // https://developers.cloudflare.com/d1/platform/limits/
  const nativeLike = nativeLikeDb.raw.prepare("SELECT ? LIKE ? AS matches");
  DB.raw.function("like", { deterministic: true }, (pattern: string, value: string) => {
    if (new TextEncoder().encode(pattern).length > 50) throw new Error("LIKE or GLOB pattern too complex");
    return nativeLike.get(value, pattern).matches;
  });
});

afterEach(() => {
  DB?.close();
  nativeLikeDb?.close();
});

async function seed(entity: EntityName, value: string, overrides: Record<string, unknown> = {}) {
  const def = ENTITIES[entity];
  const input = {
    ...(entity === "domains" ? { hostname: value } : { name: value }),
    ...(entity === "offers" ? { url: `https://offer-${++nextOffer}.example.com` } : {}),
    ...(entity === "flows" ? { campaign_id: "search-campaign" } : {}),
    ...overrides,
  };
  const query = insertEntity(def, undefined, {
    ...def.schema.parse(input),
    // The production Flow writer generates this server-owned CAS field after validation.
    ...(entity === "flows" ? { runtime_revision: crypto.randomUUID() } : {}),
  });
  const result = await DB.prepare(query.sql)
    .bind(...query.params)
    .run();
  return String(result.meta.last_row_id);
}

async function list(entity: EntityName, params: Record<string, string> = {}) {
  const response = await app.request(
    `/api/admin/${entity}?${new URLSearchParams(params)}`,
    { headers: { authorization } },
    { DB, ADMIN_JWT_SECRET: SECRET } as any,
  );
  expect(response.status).toBe(200);
  return (await response.json()) as { total: number; rows: { id: string; name?: string; hostname?: string }[] };
}

describe("#236 object list literal search", () => {
  it("the SQLite harness enforces the D1 byte boundary while preserving native LIKE", () => {
    const query = DB.raw.prepare("SELECT ? LIKE ? AS matches");
    expect(query.get("A".repeat(48), `%${"a".repeat(48)}%`).matches).toBe(1);
    expect(() => query.get("a".repeat(49), `%${"a".repeat(49)}%`)).toThrow("LIKE or GLOB pattern too complex");
    expect(() => query.get("测".repeat(17), `%${"测".repeat(17)}%`)).toThrow("LIKE or GLOB pattern too complex");
  });

  it.each([48, 49, 100])("matches all %i ASCII query characters without truncating the suffix", async (length) => {
    const query = `${"a".repeat(length - 1)}z`;
    const match = await seed("flows", `prefix-${query}-suffix`);
    await seed("flows", `prefix-${query.slice(0, -1)}y-suffix`);
    const result = await list("flows", { q: query });
    expect(result.total).toBe(1);
    expect(result.rows.map((row) => row.id)).toEqual([match]);
  });

  it.each(["测".repeat(17), "🚀".repeat(13)])(
    "matches complete multibyte queries beyond 50 bytes: %s",
    async (query) => {
      expect(new TextEncoder().encode(query).length).toBeGreaterThan(50);
      const match = await seed("flows", `prefix-${query}-suffix`);
      await seed("flows", `prefix-${query.slice(0, -2)}other-suffix`);
      const result = await list("flows", { q: query });
      expect(result.total).toBe(1);
      expect(result.rows.map((row) => row.id)).toEqual([match]);
    },
  );

  it.each(ENTITY_NAMES)("uses full literal substring search for %s", async (entity) => {
    const query = `${"x".repeat(48)}z`;
    const value = entity === "domains" ? `${query}.example.com` : `prefix-${query}-suffix`;
    const other = entity === "domains" ? `${query.slice(0, -1)}y.example.com` : `prefix-${query.slice(0, -1)}y-suffix`;
    const match = await seed(entity, value);
    await seed(entity, other);
    const result = await list(entity, { q: query.toUpperCase() });
    expect(result.total).toBe(1);
    expect(result.rows.map((row) => row.id)).toEqual([match]);
  });

  it.each(["%", "_"])("treats %s as a literal character", async (query) => {
    const match = await seed("offers", `literal${query}marker`);
    await seed("offers", "literalXmarker");
    await seed("offers", "literalmarker");
    const result = await list("offers", { q: query });
    expect(result.total).toBe(1);
    expect(result.rows.map((row) => row.id)).toEqual([match]);
  });

  it("binds SQL-looking input as literal search text", async () => {
    const query = "' OR 1=1 --";
    const match = await seed("offers", `prefix ${query} suffix`);
    await seed("offers", "ordinary offer");
    const result = await list("offers", { q: query });
    expect(result.total).toBe(1);
    expect(result.rows.map((row) => row.id)).toEqual([match]);
    expect((await list("offers")).total).toBe(2);
  });

  it("preserves SQLite's ASCII case folding without folding non-ASCII characters", async () => {
    const match = await seed("offers", "Case Æ É");
    await seed("offers", "case æ é");
    const result = await list("offers", { q: "cASE Æ É" });
    expect(result.total).toBe(1);
    expect(result.rows.map((row) => row.id)).toEqual([match]);
  });

  it("searches hostname for a complete long domain name", async () => {
    const hostname = `${"a".repeat(50)}.example.${"b".repeat(35)}.com`;
    const match = await seed("domains", hostname);
    await seed("domains", hostname.replace(/\.com$/, ".org"));
    const result = await list("domains", { q: hostname.toUpperCase() });
    expect(result.total).toBe(1);
    expect(result.rows.map((row) => row.id)).toEqual([match]);
  });

  it("keeps empty/blank queries unfiltered and returns an empty page for no match", async () => {
    await seed("offers", "visible");
    const archived = await seed("offers", "archived");
    DB.raw.prepare("UPDATE offers SET archived_at = '2026-11-10' WHERE id = ?").run(archived);
    const queries: Record<string, string>[] = [{}, { q: "" }, { q: "   " }];
    for (const params of queries) {
      const result = await list("offers", params);
      expect(result.total).toBe(1);
      expect(result.rows.map((row) => row.name)).toEqual(["visible"]);
    }
    expect(await list("offers", { q: "absent" })).toMatchObject({ total: 0, rows: [] });
  });

  it("keeps list, count, campaign/state filters and pagination consistent", async () => {
    const query = `${"long-search-".repeat(5)}end`;
    const ids = await Promise.all(["a", "b", "c"].map((suffix) => seed("flows", `${query}-${suffix}`)));
    await seed("flows", `${query}-other-campaign`, { campaign_id: "other" });
    await seed("flows", `${query}-inactive`, { state: "inactive" });
    await seed("flows", `${query.slice(0, -1)}x-near-match`);
    const archived = await seed("flows", `${query}-archived`);
    DB.raw.prepare("UPDATE flows SET archived_at = '2026-11-10' WHERE id = ?").run(archived);
    const params = {
      q: query,
      campaign_id: "search-campaign",
      state: "active",
      sort: "name",
      order: "asc",
      limit: "1",
    };
    for (const [offset, id] of ids.entries()) {
      const result = await list("flows", { ...params, offset: String(offset) });
      expect(result.total).toBe(3);
      expect(result.rows.map((row) => row.id)).toEqual([id]);
    }
    expect(await list("flows", { ...params, offset: "3" })).toMatchObject({ total: 3, rows: [] });
  });

  it("combines literal search with group/network filters", async () => {
    const query = "offer_%";
    const match = await seed("offers", `prefix-${query}-suffix`, { group_name: "selected", network_id: "network-1" });
    await seed("offers", `${query}-other-group`, { group_name: "other", network_id: "network-1" });
    await seed("offers", `${query}-other-network`, { group_name: "selected", network_id: "network-2" });
    await seed("offers", "offer-plain", { group_name: "selected", network_id: "network-1" });
    const result = await list("offers", { q: query, group: "selected", network: "network-1" });
    expect(result.total).toBe(1);
    expect(result.rows.map((row) => row.id)).toEqual([match]);
  });

  it("combines literal search with campaign source filters", async () => {
    const query = "campaign_%";
    const match = await seed("campaigns", `prefix-${query}-suffix`, { default_source_id: "source-1" });
    await seed("campaigns", `${query}-other-source`, { default_source_id: "source-2" });
    await seed("campaigns", "campaign-plain", { default_source_id: "source-1" });
    const result = await list("campaigns", { q: query, source: "source-1" });
    expect(result.total).toBe(1);
    expect(result.rows.map((row) => row.id)).toEqual([match]);
  });
});
