import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const path = "/api/admin/analytics/progression/rollup-diagnostic";
const secret = "test-rollup-admin-secret-255-000000";
const flowId = "24600000000000000002";
let authorization: string;
const databases: Awaited<ReturnType<typeof createTestD1>>[] = [];
beforeAll(async () => {
  authorization = `Bearer ${(await signJwt("admin", secret)).token}`;
});
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  vi.restoreAllMocks();
});
function envelope(factor = 1) {
  const dimensions = {
    flowId,
    landingId: "24600000000000000003",
    sourceId: "",
    flowSchemaRevision: "b9e337f0-15c8-4b98-a7c0-ad0c10cac914",
    selectionStage: "before",
  };
  return {
    data: [
      {
        ...dimensions,
        actualOfferId: "",
        fromLanding: 0,
        events: 1.5 * factor,
        lpViews: 1.5 * factor,
        lpClicks: 0,
        offerVisits: 0,
      },
      {
        ...dimensions,
        actualOfferId: "24600000000000000004",
        fromLanding: 1,
        events: 2.5 * factor,
        lpViews: 0,
        lpClicks: 2.5 * factor,
        offerVisits: 2.5 * factor,
      },
    ],
    rows: 2,
    statistics: { elapsed_ms: 2, rows_read: 40, bytes_read: 500 },
  };
}
function resources(environment = "preview") {
  return {
    ENVIRONMENT: environment,
    ADMIN_JWT_SECRET: secret,
    CF_VERSION_METADATA: { id: "rollup-test-version", tag: "test-255", timestamp: "2026-11-10T00:00:00Z" },
    DB: { prepare: vi.fn(), batch: vi.fn() },
    ADMIN_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
    ANALYTICS_SQL: { query: vi.fn().mockResolvedValue(envelope()) },
    PROGRESSION_AE: { writeDataPoint: vi.fn() },
    CLICK_AE: { writeDataPoint: vi.fn() },
    DOMAIN_CONFIG_CACHE: { get: vi.fn(), put: vi.fn() },
  };
}
function request(env: unknown, body?: string, suffix = "", authenticated = true, contentType = "application/json") {
  return app.request(
    path + suffix,
    {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(authenticated ? { authorization } : {}),
        ...(body === undefined ? {} : { "content-type": contentType }),
      },
      ...(body === undefined ? {} : { body }),
    },
    env as never,
  );
}
async function sqlite() {
  const db = await createTestD1();
  databases.push(db);
  return db;
}
function noResources(env: ReturnType<typeof resources>) {
  expect(env.DB.prepare).not.toHaveBeenCalled();
  expect(env.DB.batch).not.toHaveBeenCalled();
  expect(env.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
  expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  expect(env.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
  expect(env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
  expect(env.DOMAIN_CONFIG_CACHE.put).not.toHaveBeenCalled();
}

describe("#255 fixed Preview rollup diagnostic boundary", () => {
  it.each([undefined, '{"attempt":1}'])("authenticates before any resource or parsing: %s", async (body) => {
    const env = resources();
    const res = await request(env, body, "?sql=SELECT", false);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
    noResources(env);
  });
  it.each(["prod", "staging", "unknown", ""])("is 404 before limiter/database/source in %s", async (environment) => {
    for (const body of [undefined, '{"attempt":1}']) {
      const env = resources(environment);
      const res = await request(env, body);
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
      noResources(env);
    }
  });
  it.each([
    "",
    "{}",
    '{"attempt":0}',
    '{"attempt":3}',
    '{"attempt":"1"}',
    '{"attempt":1.0}',
    '{"attempt":1e0}',
    '{"attempt":1,"attempt":2}',
    '{"attempt":1,"scope":"x"}',
    '[{"attempt":1}]',
    '{"\\u0061ttempt":1}',
    "null",
    "x".repeat(65),
    " ".repeat(64) + '{"attempt":1}',
    '\u00a0{"attempt":1}',
    '\ufeff{"attempt":1}',
  ])("rejects invalid/ambiguous bounded POST before resources: %s", async (body) => {
    const env = resources();
    const res = await request(env, body);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ ok: false, code: "invalid_request" });
    noResources(env);
  });
  it("rejects query parameters for both methods and non-JSON before resources", async () => {
    const env = resources();
    expect((await request(env, undefined, "?attempt=1")).status).toBe(400);
    expect((await request(env, '{"attempt":1}', "?hour=x")).status).toBe(400);
    expect((await request(env, '{"attempt":1}', "", true, "text/plain")).status).toBe(400);
    noResources(env);
  });
  it("rejects and cancels an oversized stream without waiting for EOF", async () => {
    const env = resources();
    const cancel = vi.fn();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        controller = stream;
        stream.enqueue(new TextEncoder().encode(" ".repeat(65)));
      },
      cancel,
    });
    const response = app.request(
      new Request("http://localhost" + path, {
        method: "POST",
        headers: { authorization, "content-type": "application/json" },
        body,
        duplex: "half",
      } as RequestInit),
      undefined,
      env as never,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        response,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), 200);
        }),
      ]);
      expect(result, "oversized body must be rejected before the client sends EOF").not.toBeNull();
      expect(result?.status).toBe(400);
      expect(await result?.json()).toMatchObject({ ok: false, code: "invalid_request" });
      expect(cancel).toHaveBeenCalledTimes(1);
      noResources(env);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (cancel.mock.calls.length === 0) controller.close();
      await response;
    }
  });
  it("uses one dedicated limiter key and fails safe on denial or malformed resource", async () => {
    for (const result of [{ success: false }, {}]) {
      const env = resources();
      env.ADMIN_RATE_LIMITER.limit.mockResolvedValue(result as never);
      const res = await request(env);
      expect(res.status).toBe("success" in result ? 429 : 503);
      expect(env.ADMIN_RATE_LIMITER.limit).toHaveBeenCalledExactlyOnceWith({
        key: expect.stringMatching(/^progression-rollup-diagnostic:.+/),
      });
      expect(env.DB.prepare).not.toHaveBeenCalled();
      expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    }
    const env = resources();
    env.ADMIN_RATE_LIMITER.limit.mockRejectedValue(new Error("private limiter failure"));
    const res = await request(env);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("private");
  });

  it.each([
    [{ success: false }, 429, "rate_limited"],
    [{}, 503, "limiter_unavailable"],
  ] as const)(
    "denies valid POST before consuming a durable slot when limiter returns %j",
    async (result, status, code) => {
      const env = resources();
      env.ADMIN_RATE_LIMITER.limit.mockResolvedValue(result as never);
      const response = await request(env, '{"attempt":1}');
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("retry-after")).toBe(status === 429 ? "60" : null);
      expect(await response.json()).toMatchObject({ ok: false, code, captureState: "not_enabled" });
      expect(env.DB.prepare).not.toHaveBeenCalled();
      expect(env.DB.batch).not.toHaveBeenCalled();
      expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
      expect(env.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
    },
  );
  it("GET absent is one read, no insert, no source, and no capture inference", async () => {
    const db = await sqlite();
    const env = { ...resources(), DB: db };
    const prepare = vi.spyOn(db, "prepare");
    const batch = vi.spyOn(db, "batch");
    const res = await request(env);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      ok: true,
      synthetic: true,
      captureState: "not_enabled",
      state: "not_published",
      counts: null,
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0][0]).toMatch(/^\s*(WITH|SELECT)\b/i);
    expect(batch).not.toHaveBeenCalled();
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM progression_rollup_hours").get()).toEqual({ n: 0 });
  });
  it("publishes each own source as a replacement and denies all slot replays without SQL", async () => {
    const db = await sqlite();
    const env = { ...resources(), DB: db };
    const first = await request(env, '{"attempt":1}');
    expect(first.status).toBe(200);
    const source1 = (await first.json()) as { snapshotId: string; source: { aggregate: unknown } };
    expect(source1).toMatchObject({
      ok: true,
      synthetic: true,
      captureState: "not_enabled",
      source: { groupCount: 2, aggregate: { events: 4, lpViews: 1.5, lpClicks: 2.5, offerVisits: 2.5 } },
    });
    const read1 = await request(env);
    expect(await read1.json()).toMatchObject({
      state: "published",
      published: { snapshotId: source1.snapshotId },
      counts: { lpViews: 1.5, lpClicks: 2.5, offerVisits: 2.5 },
    });
    env.ANALYTICS_SQL.query.mockResolvedValue(envelope(2));
    const second = await request(env, ' { "attempt" : 2 } ');
    expect(second.status).toBe(200);
    const source2 = (await second.json()) as { snapshotId: string };
    expect(source2.snapshotId).not.toBe(source1.snapshotId);
    expect(await (await request(env)).json()).toMatchObject({
      state: "published",
      published: { snapshotId: source2.snapshotId },
      counts: { events: 8, lpViews: 3, lpClicks: 5, offerVisits: 5 },
    });
    expect((await request(env, '{"attempt":1}')).status).toBe(409);
    expect((await request(env, '{"attempt":2}')).status).toBe(409);
    expect(env.ANALYTICS_SQL.query).toHaveBeenCalledTimes(2);
    const query = env.ANALYTICS_SQL.query.mock.calls[0][0] as unknown as {
      query: string;
      params: Record<string, unknown>;
    };
    expect(query.query).toContain("LIMIT 1001");
    expect(query.params).toMatchObject({
      campaignId: "24600000000000000001",
      generation: "probe:def17dce-eff5-46c9-86d2-1fd9f50da6e9",
      since: "2026-11-09T20:00:00.000Z",
      until: "2026-11-09T21:00:00.000Z",
    });
    expect(env.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
    expect(env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
    expect(env.DOMAIN_CONFIG_CACHE.put).not.toHaveBeenCalled();
  });
  it("never mixes its source receipt with a newer publication completed before its read", async () => {
    const db = await sqlite();
    const env = { ...resources(), DB: db };
    const prepare = db.prepare;
    let replaced = false;
    let replacement: Record<string, unknown> | undefined;
    db.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (!sql.includes("WITH current AS")) return statement;
      return {
        bind: (...params: unknown[]) => {
          const bound = statement.bind(...params);
          return {
            first: async () => {
              if (!replaced) {
                replaced = true;
                env.ANALYTICS_SQL.query.mockResolvedValue(envelope(2));
                const second = await request(env, '{"attempt":2}');
                expect(second.status).toBe(200);
                replacement = (await second.json()) as Record<string, unknown>;
              }
              return bound.first();
            },
          };
        },
      };
    };
    const first = await request(env, '{"attempt":1}');
    const receipt = (await first.json()) as {
      ok: boolean;
      code?: string;
      snapshotId?: string;
      published?: { snapshotId: string; fence: number };
      counts?: { events: number };
      source?: { aggregate: { events: number } };
    };
    expect(replacement).toMatchObject({ ok: true, published: { fence: 2 }, counts: { events: 8 } });
    if (receipt.ok) {
      expect(receipt.snapshotId).toBe(receipt.published?.snapshotId);
      expect(receipt.published?.fence).toBe(1);
      expect(receipt.counts?.events).toBe(receipt.source?.aggregate.events);
      expect(receipt.source?.aggregate.events).toBe(4);
    } else {
      expect(first.status).toBe(503);
      expect(receipt.code).toBe("publication_unknown");
    }
  });
  it("does not begin publication when the final count chunk crosses the soft deadline", async () => {
    const db = await sqlite();
    const countStatements = new WeakSet<object>();
    const prepare = db.prepare;
    const batch = db.batch;
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    db.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (!sql.includes("INSERT INTO progression_stats_hourly")) return statement;
      return {
        bind: (...params: unknown[]) => {
          const bound = statement.bind(...params);
          countStatements.add(bound);
          return bound;
        },
      };
    };
    db.batch = async (statements: D1PreparedStatement[]) => {
      const result = await batch(statements);
      if (statements.some((statement) => countStatements.has(statement))) now += 21_000;
      return result;
    };
    const res = await request({ ...resources(), DB: db }, '{"attempt":1}');
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, code: "deadline_exceeded" });
    expect(db.raw.prepare("SELECT published_snapshot_id FROM progression_rollup_hours").get()).toEqual({
      published_snapshot_id: null,
    });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM progression_stats_hourly").get()).toEqual({ n: 2 });
  });
  it("does not publish an empty source after metadata recording crosses the soft deadline", async () => {
    const db = await sqlite();
    const prepare = db.prepare;
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    db.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (!sql.includes("UPDATE progression_rollup_snapshots SET expected_group_count=")) return statement;
      return {
        bind: (...params: unknown[]) => {
          const bound = statement.bind(...params);
          return {
            run: async () => {
              const result = await bound.run();
              now += 21_000;
              return result;
            },
          };
        },
      };
    };
    const env = { ...resources(), DB: db };
    env.ANALYTICS_SQL.query.mockResolvedValue({ ...envelope(), data: [], rows: 0 });
    const res = await request(env, '{"attempt":1}');
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, code: "deadline_exceeded" });
    expect(db.raw.prepare("SELECT published_snapshot_id FROM progression_rollup_hours").get()).toEqual({
      published_snapshot_id: null,
    });
  });
  it("consumes failed slot and never calls source for replay or unqualified slot2", async () => {
    const db = await sqlite();
    const env = { ...resources(), DB: db };
    expect((await request(env, '{"attempt":2}')).status).toBe(409);
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    env.ANALYTICS_SQL.query.mockRejectedValue(new Error("secret query details"));
    const failed = await request(env, '{"attempt":1}');
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toContain("secret");
    expect((await request(env, '{"attempt":1}')).status).toBe(409);
    expect((await request(env, '{"attempt":2}')).status).toBe(409);
    expect(env.ANALYTICS_SQL.query).toHaveBeenCalledTimes(1);
    expect(await (await request(env)).json()).toMatchObject({ ok: false, state: "unavailable", counts: null });
  });
  it("database failures expose safe codes and never become empty published counts", async () => {
    const env = resources();
    env.DB.prepare.mockImplementation(() => {
      throw new Error("private db SQL");
    });
    const res = await request(env);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain("private");
    expect(text).not.toContain('"lpViews":0');
  });
});
