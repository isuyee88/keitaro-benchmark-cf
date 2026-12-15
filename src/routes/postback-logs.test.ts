import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { writeConversion } from "../lib/conversions";
import { drainPostbackOutbox } from "../lib/postback-outbox";
import { batchInsertAdminLogs, postbackResultsToLogs } from "../lib/admin-logs";
import { resetS2SSummaryCache } from "../lib/postback-log";

const SECRET = "test-admin-secret-0123456789abcdef";
let auth: { authorization: string };
let db: Awaited<ReturnType<typeof createTestD1>>;
beforeAll(async () => {
  auth = { authorization: `Bearer ${(await signJwt("admin", SECRET)).token}` };
});
beforeEach(async () => {
  resetS2SSummaryCache();
  db = await createTestD1();
});
afterEach(() => {
  db.close();
  vi.unstubAllGlobals();
});
const get = (suffix = "", headers = auth) =>
  app.request(`/api/admin/logs/s2s${suffix}`, { headers }, { DB: db, ADMIN_JWT_SECRET: SECRET } as never);

async function seedQueue() {
  for (const [index, state] of ["pending", "pending", "in_flight", "delivered", "failed"].entries()) {
    await db
      .prepare(
        `INSERT INTO postback_outbox (conversion_id, target_index, method, url, body, entity_type, entity_id, state, attempts, lease_token, last_error, created_at) VALUES (?, 0, 'POST', ?, 'private-body', 'campaign_id', '7', ?, ?, 'private-lease', 'private-error', ?)`,
      )
      .bind(
        `conversion-${index}`,
        "https://user:private-password@partner.example/callback?secret=private-query&tid=conversion-" + index,
        state,
        index,
        "2026-11-10T00:00:00.000Z",
      )
      .run();
  }
}
async function seedAttempts() {
  for (const [status, error, metadata] of [
    [204, null, '{"attempts":2,"queueState":"delivered","secret":"private-meta"}'],
    [503, "private-error", "{"],
    [null, "timeout", "null"],
    [200, "network error", "[1]"],
  ] as const) {
    await db
      .prepare(
        `INSERT INTO admin_logs (category, action, entity_type, entity_id, method, url, status, error, metadata, created_at) VALUES ('postback', 'outbound_fetch', 'campaign_id', '7', 'GET', ?, ?, ?, ?, '2026-11-10T00:00:00.000Z')`,
      )
      .bind(
        "https://user:private-password@partner.example/callback?secret=private-query&tid=conversion-attempt",
        status,
        error,
        metadata,
      )
      .run();
  }
  await db
    .prepare("INSERT INTO admin_logs (category,action) VALUES ('postback','other'),('cron','outbound_fetch')")
    .run();
}

describe("S2S read APIs (#272)", () => {
  it("requires admin authentication and returns no-store for both sources", async () => {
    for (const suffix of ["", "/queue"]) {
      expect((await get(suffix, {} as never)).status).toBe(401);
      expect((await get(suffix, { authorization: "Bearer invalid" })).status).toBe(401);
      const response = await get(suffix);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({ ok: true, rows: [], nextCursor: null, summary: { total: 0 } });
    }
  });

  it("separates all five task states, summarizes all filtered tasks and redacts secrets", async () => {
    await seedQueue();
    const response = await get("/queue?limit=2");
    expect(response.status).toBe(200);
    const body = (await response.json()) as any;
    expect(body.summary).toEqual({ total: 5, waiting: 1, retry_pending: 1, in_flight: 1, delivered: 1, failed: 1 });
    expect(body.rows.map((row: any) => row.id)).toEqual([5, 4]);
    expect(body.nextCursor).toBe(4);
    expect(body.rows[0]).toMatchObject({
      state: "failed",
      destination: "https://partner.example/callback?secret=***&tid=conversion-4",
      error: "delivery_error",
    });
    expect(JSON.stringify(body)).not.toMatch(/private-|lease_token|"body"/);
    const page2 = (await (await get("/queue?limit=2&before_id=4")).json()) as any;
    expect(page2.rows.map((row: any) => row.state)).toEqual(["in_flight", "retry_pending"]);
    expect(page2.summary.total).toBe(5);
    const last = (await (await get("/queue?limit=2&before_id=2")).json()) as any;
    expect(last.rows[0].state).toBe("waiting");
    expect(last.nextCursor).toBeNull();
  });

  it("keeps cursors stable on identical timestamps and inserts, applies UTC half-open dates and entity/state filters", async () => {
    await seedQueue();
    const first = (await (await get("/queue?limit=2")).json()) as any;
    await db
      .prepare(
        "INSERT INTO postback_outbox (conversion_id,target_index,method,url,created_at) VALUES ('new',0,'GET','https://example.com','2026-11-11T00:00:00.000Z')",
      )
      .run();
    const next = (await (await get(`/queue?limit=2&before_id=${first.nextCursor}`)).json()) as any;
    expect(next.rows.map((row: any) => row.id)).toEqual([3, 2]);
    const filtered = (await (
      await get(
        "/queue?since=2026-11-10T00:00:00.000Z&until=2026-11-11T00:00:00.000Z&entity_type=campaign_id&entity_id=7&state=retry_pending",
      )
    ).json()) as any;
    expect(filtered.rows.map((row: any) => row.id)).toEqual([2]);
    expect(filtered.summary.total).toBe(1);
    expect(((await (await get("/queue?entity_type=source_id&entity_id=7")).json()) as any).rows).toEqual([]);
    expect(((await (await get("/queue?entity_id=7%27%20OR%201%3D1--")).json()) as any).rows).toEqual([]);
  });

  it("returns only actual attempts with safe legacy metadata and filtered attempt totals", async () => {
    await seedAttempts();
    const body = (await (await get("?limit=2")).json()) as any;
    expect(body.summary).toEqual({ total: 4, succeeded: 1, failed: 3 });
    expect(body.rows.map((row: any) => row.id)).toEqual([4, 3]);
    expect(body.rows[0]).toMatchObject({ state: "failed", error: "network_error", attempts: null, queueState: null });
    expect(body.rows[1].error).toBe("timeout");
    const next = (await (await get("?limit=2&before_id=3")).json()) as any;
    expect(next.rows[1]).toMatchObject({
      state: "succeeded",
      attempts: 2,
      queueState: "delivered",
      destination: "https://partner.example/callback?secret=***&tid=conversion-attempt",
      retryable: false,
      terminal: false,
    });
    expect(next.rows[0].error).toBe("http_error");
    expect(JSON.stringify([body, next])).not.toMatch(/private-|metadata/);
    const filtered = (await (
      await get("?state=succeeded&entity_id=7&since=2026-11-10T00:00:00.000Z&until=2026-11-11T00:00:00.000Z")
    ).json()) as any;
    expect(filtered.rows).toHaveLength(1);
    expect(filtered.summary.total).toBe(1);
  });

  it.each([
    "limit=0",
    "limit=101",
    "limit=1.5",
    "limit=1e1",
    "before_id=0",
    "before_id=9007199254740992",
    "state=unknown",
    "entity_type=invalid",
    "entity_id=",
    "since=yesterday",
    "since=2026-02-30T00:00:00.000Z",
    "since=2026-11-10",
    "until=2026-11-09T00:00:00.000Z&since=2026-11-10T00:00:00.000Z",
    "limit=1&limit=2",
    "q=private-query",
  ])("rejects invalid or unsupported query %s", async (query) => {
    for (const suffix of ["", "/queue"]) expect((await get(`${suffix}?${query}`)).status).toBe(400);
  });

  it("uses fixed safe errors for DB failures", async () => {
    const response = await app.request("/api/admin/logs/s2s/queue", { headers: auth }, {
      ADMIN_JWT_SECRET: SECRET,
      DB: {
        prepare() {
          throw new Error("private-sql-host-token");
        },
      },
    } as never);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ ok: false, status: 502, error: "S2S logs unavailable" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("preserves approved timing fields and safely handles invalid legacy URLs and metadata types", async () => {
    await db
      .prepare(
        `INSERT INTO admin_logs (category, action, url, error, latency_ms, metadata) VALUES ('postback', 'outbound_fetch', 'not-a-url', 'private-error', 17, ?)`,
      )
      .bind(JSON.stringify({ attempts: -1, queueState: "private-state" }))
      .run();
    await db
      .prepare(`INSERT INTO admin_logs (category, action, metadata) VALUES ('postback', 'outbound_fetch', NULL)`)
      .run();
    const response = (await (await get()).json()) as any;
    expect(response.rows[1]).toMatchObject({
      destination: "[invalid-url]",
      error: "delivery_error",
      latencyMs: 17,
      attempts: null,
      queueState: null,
    });
    expect(response.rows[0]).toMatchObject({ attempts: null, queueState: null, latencyMs: null });
    await seedQueue();
    await db
      .prepare("UPDATE postback_outbox SET updated_at='2026-11-10T12:00:00.000Z', entity_id=? WHERE id=1")
      .bind("x".repeat(128))
      .run();
    const tasks = (await (await get(`/queue?entity_id=${"x".repeat(128)}&since=2026-11-10T00:00:00Z`)).json()) as any;
    expect(tasks.rows).toHaveLength(1);
    expect(tasks.rows[0].updatedAt).toBe("2026-11-10T12:00:00.000Z");
    for (const query of [
      `entity_id=${"x".repeat(129)}`,
      "entity_id=%00",
      "since=2026-13-01T00:00:00Z",
      "state=waiting",
    ]) {
      expect((await get(`?${query}`)).status).toBe(400);
    }
  });

  it("reads real writer/drain results independently as one task and two delivery attempts", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response(null, { status: 503 }))
        .mockResolvedValueOnce(new Response(null, { status: 204 })),
    );
    await writeConversion(db, { conversionId: "test", clickId: "click", campaignId: "7", status: "sale" }, [
      {
        url: "https://partner.example/callback?secret=private-query&tid=test",
        method: "POST",
        body: "private-body",
        entityType: "campaign_id",
        entityId: "7",
      },
    ]);
    let now = Date.now() + 60_000;
    const first = await drainPostbackOutbox(db, { now: () => now });
    await batchInsertAdminLogs(db, postbackResultsToLogs(first.results));
    expect(((await (await get("/queue")).json()) as any).rows[0]).toMatchObject({
      state: "retry_pending",
      attempts: 1,
    });
    now += 60_000;
    const second = await drainPostbackOutbox(db, { now: () => now });
    await batchInsertAdminLogs(db, postbackResultsToLogs(second.results));
    const tasks = (await (await get("/queue")).json()) as any;
    const attempts = (await (await get()).json()) as any;
    expect(tasks.summary).toMatchObject({ total: 1, delivered: 1 });
    expect(tasks.rows[0]).toMatchObject({
      state: "delivered",
      attempts: 2,
      status: 204,
      conversionId: "test",
      clickId: "click",
      destination: "https://partner.example/callback?secret=***&tid=test",
    });
    expect(attempts.summary).toEqual({ total: 2, succeeded: 1, failed: 1 });
    expect(attempts.rows[0]).toMatchObject({
      state: "succeeded",
      queueState: "delivered",
      conversionId: "test",
      clickId: "click",
      retryable: false,
      terminal: false,
    });
    expect(attempts.rows[1]).toMatchObject({
      state: "failed",
      queueState: "deferred",
      conversionId: "test",
      clickId: "click",
      retryable: true,
      terminal: false,
    });
    const serialized = JSON.stringify([tasks, attempts]);
    expect(serialized).not.toContain("private-query");
    expect(serialized).not.toContain("private-body");
  });

  // #298：S2S 日志保留 outbox 真实写入的分支代码并给出可读 reason；未知串仍折叠为 delivery_error。
  it("surfaces actual outbox branch codes with readable reasons (#298)", async () => {
    for (const [index, [state, attempts, lastError]] of [
      ["failed", 2, "callback_reference_not_outbound"],
      ["pending", 1, "invalid_outbound_url"],
      ["pending", 0, null],
      ["delivered", 1, null],
    ].entries()) {
      await db
        .prepare(
          `INSERT INTO postback_outbox (conversion_id, target_index, method, url, entity_type, entity_id, state, attempts, last_error, created_at) VALUES (?, 0, 'POST', 'https://partner.example/private-path', 'campaign_id', '298', ?, ?, ?, '2026-11-10T00:00:00.000Z')`,
        )
        .bind(`reason-${index}`, state, attempts, lastError)
        .run();
    }
    const body = (await (await get("/queue?entity_id=298")).json()) as any;
    // id DESC：reason-3(delivered)、reason-2(waiting)、reason-1(retry_pending)、reason-0(failed)。
    expect(body.rows.map((row: any) => [row.state, row.error, row.reason])).toEqual([
      ["delivered", null, null],
      ["waiting", null, "Waiting for the first delivery attempt"],
      ["retry_pending", "invalid_outbound_url", "Configured postback URL is invalid; a retry is scheduled"],
      ["failed", "callback_reference_not_outbound", "Conversion is not linked to an outbound postback reference"],
    ]);
  });

  it("reports readable attempt failure reasons and keeps unknown errors unclassified (#298)", async () => {
    for (const [status, error] of [
      [500, null],
      [204, null],
      [null, "private-error"],
    ] as const) {
      await db
        .prepare(
          `INSERT INTO admin_logs (category, action, entity_type, entity_id, method, url, status, error, created_at) VALUES ('postback', 'outbound_fetch', 'campaign_id', '298', 'GET', 'https://partner.example/private-path', ?, ?, '2026-11-10T00:00:00.000Z')`,
        )
        .bind(status, error)
        .run();
    }
    const body = (await (await get("?entity_id=298")).json()) as any;
    // id DESC = 后插入在前：未分类错误折叠 delivery_error、succeeded(204)、http_error(500)。
    expect(body.rows.map((row: any) => [row.state, row.error, row.reason])).toEqual([
      ["failed", "delivery_error", "Delivery failed with an unclassified error"],
      ["succeeded", null, null],
      ["failed", "http_error", "Destination responded with a non-2xx status"],
    ]);
  });

  it("surfaces terminal non-retryable failures with conversion/click identity and full destination URL", async () => {
    await db
      .prepare(
        `INSERT INTO admin_logs (category, action, entity_type, entity_id, method, url, status, error, metadata, created_at)
         VALUES ('postback', 'outbound_fetch', 'source_id', '198', 'GET', ?, 400, 'HTTP 400', ?, '2026-11-10T00:00:00.000Z')`,
      )
      .bind(
        "https://partner.example/cb?tid=conv-terminal&payout=12.5&token=***",
        JSON.stringify({
          attempts: 1,
          queueState: "failed",
          conversion_id: "conv-terminal",
          click_id: "click-terminal",
          revenue: 12.5,
          payout: 12.5,
          currency: "USD",
          retryable: false,
          terminal: true,
          failure_reason: "non_retryable_status",
        }),
      )
      .run();
    const body = (await (await get("?entity_id=198")).json()) as any;
    expect(body.rows[0]).toMatchObject({
      state: "failed",
      destination: "https://partner.example/cb?tid=conv-terminal&payout=12.5&token=***",
      conversionId: "conv-terminal",
      clickId: "click-terminal",
      retryable: false,
      terminal: true,
      failureReason: "non_retryable_status",
      error: "http_error",
    });
  });

  it("reuses bounded summary cache on cursor pagination and refreshes on un-cursored query (#628)", async () => {
    for (let i = 0; i < 3; i += 1) {
      await db
        .prepare(
          `INSERT INTO admin_logs (category, action, entity_type, entity_id, method, url, status, created_at)
           VALUES ('postback', 'outbound_fetch', 'campaign_id', '628', 'GET', 'https://partner.example/cb', 200, '2026-11-10T00:00:00.000Z')`,
        )
        .run();
    }
    const prepSpy = vi.spyOn(db, "prepare");
    const countGroupBy = () =>
      prepSpy.mock.calls.filter(([sql]) => typeof sql === "string" && sql.includes("GROUP BY display_state")).length;

    const p1 = (await (await get("?entity_id=628&limit=2")).json()) as any;
    expect(p1.rows).toHaveLength(2);
    expect(p1.summary.total).toBe(3);
    expect(countGroupBy()).toBe(1);

    const p2 = (await (await get(`?entity_id=628&limit=2&before_id=${p1.nextCursor}`)).json()) as any;
    expect(p2.rows).toHaveLength(1);
    expect(p2.summary.total).toBe(3);
    expect(countGroupBy()).toBe(1); // 翻页复用 summary，0 次额外 GROUP BY

    await db
      .prepare(
        `INSERT INTO admin_logs (category, action, entity_type, entity_id, method, url, status, created_at)
         VALUES ('postback', 'outbound_fetch', 'campaign_id', '628', 'GET', 'https://partner.example/cb', 500, '2026-11-10T00:00:00.000Z')`,
      )
      .run();
    const refreshed = (await (await get("?entity_id=628&limit=2")).json()) as any;
    expect(refreshed.summary.total).toBe(4);
    expect(refreshed.summary.failed).toBe(1);
    expect(countGroupBy()).toBe(2); // 无游标刷新重新计算准确总数
  });
});

describe("POST /api/admin/logs/s2s/:id/retry (#1188 F10)", () => {
  const postRetry = (id: string | number, headers = auth) =>
    app.request(`/api/admin/logs/s2s/${id}/retry`, { method: "POST", headers }, {
      DB: db,
      ADMIN_JWT_SECRET: SECRET,
    } as never);

  it("requires admin authentication and validates id", async () => {
    expect((await postRetry(1, {} as never)).status).toBe(401);
    expect((await postRetry(1, { authorization: "Bearer invalid" })).status).toBe(401);
    expect((await postRetry("0")).status).toBe(400);
    expect((await postRetry("abc")).status).toBe(400);
  });

  it("returns 404 when outbox record does not exist", async () => {
    const res = await postRetry(99999);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ ok: false, status: 404 });
  });

  it("resets terminal failed outbox item to pending (attempts=0, clears last_error) and writes admin_logs", async () => {
    await db
      .prepare(
        `INSERT INTO postback_outbox
           (conversion_id, target_index, method, url, entity_type, entity_id, state, attempts, last_status, last_error, available_at)
         VALUES ('conv-fail-1', 0, 'POST', 'https://partner.example/cb', 'campaign_id', '7', 'failed', 8, 503, 'HTTP 503', '2099-01-01T00:00:00.000Z')`,
      )
      .run();

    const res = await postRetry(1);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({ ok: true, id: 1, state: "pending", attempts: 0 });

    const row = (await db
      .prepare("SELECT state, attempts, last_error, last_status, available_at FROM postback_outbox WHERE id = 1")
      .first()) as any;
    expect(row).toMatchObject({
      state: "pending",
      attempts: 0,
      last_error: null,
      last_status: null,
    });
    expect(Date.parse(row.available_at)).toBeLessThanOrEqual(Date.now() + 5000);

    const audit = (await db
      .prepare(
        "SELECT category, action, entity_type, entity_id, metadata FROM admin_logs WHERE category = 's2s' AND action = 'manual_retry'",
      )
      .first()) as any;
    expect(audit).toBeTruthy();
    expect(audit.entity_type).toBe("campaign_id");
    expect(audit.entity_id).toBe("7");
    expect(JSON.parse(audit.metadata)).toMatchObject({
      outboxId: 1,
      conversionId: "conv-fail-1",
      previousState: "failed",
    });
  });

  it("returns 409 for delivered/pending/in_flight outbox records and does not mutate or write audit log", async () => {
    for (const [idx, state] of ["delivered", "pending", "in_flight"].entries()) {
      await db
        .prepare(
          `INSERT INTO postback_outbox (conversion_id, target_index, method, url, state, attempts, last_error)
           VALUES (?, 0, 'GET', 'https://partner.example/cb', ?, ?, ?)`,
        )
        .bind(`conv-${state}`, state, idx + 1, state === "delivered" ? null : "err")
        .run();
    }

    for (const [id, state] of [
      [1, "delivered"],
      [2, "pending"],
      [3, "in_flight"],
    ] as const) {
      const res = await postRetry(id);
      expect(res.status).toBe(409);
      const body = (await res.json()) as any;
      expect(body.ok).toBe(false);
      expect(body.status).toBe(409);
      const row = (await db.prepare("SELECT state FROM postback_outbox WHERE id = ?").bind(id).first()) as any;
      expect(row.state).toBe(state);
    }

    const auditCount = (await db
      .prepare("SELECT COUNT(*) AS n FROM admin_logs WHERE category = 's2s' AND action = 'manual_retry'")
      .first()) as any;
    expect(auditCount.n).toBe(0);
  });
});
