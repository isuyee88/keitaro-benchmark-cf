import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  acquireRollup,
  failRollup,
  publishRollup,
  readRollup,
  recordRollupSource,
  writeRollupGroups,
} from "./progression-rollup-store";
import type { RollupGroup, RollupIdentity, RollupSource } from "./progression-rollup-contract";

const identity: RollupIdentity = {
  namespace: "synthetic:b3a:255:acceptance1",
  resourceRole: "preview",
  eventSchema: "progression.v1",
  timeAxis: "analytics-engine-timestamp",
  campaignId: "24600000000000000001",
  captureGeneration: "probe:def17dce-eff5-46c9-86d2-1fd9f50da6e9",
  hourStartUtc: "2026-11-09T20:00:00.000Z",
};
const flowId = "24600000000000000002";
const revision = "f819e4bc-a6a8-48f3-bb04-b2a4077268c1";
const group = (overrides: Partial<RollupGroup> = {}): RollupGroup => {
  const row = {
    flowId,
    landingId: "24600000000000000003",
    actualOfferId: "",
    sourceId: "",
    flowSchemaRevision: revision,
    selectionStage: "before" as const,
    fromLanding: false,
    events: 2.5,
    lpViews: 2.5,
    lpClicks: 0,
    offerVisits: 0,
    ...overrides,
  };
  return {
    ...row,
    groupKey: JSON.stringify([
      row.flowId,
      row.landingId,
      row.actualOfferId,
      row.sourceId,
      row.flowSchemaRevision,
      row.selectionStage,
      row.fromLanding,
    ]),
  };
};
const offer = (n = 3.75) =>
  group({
    actualOfferId: "24600000000000000004",
    fromLanding: true,
    events: n,
    lpViews: 0,
    lpClicks: n,
    offerVisits: n,
  });
const source = (groups: RollupGroup[] = [group(), offer()], when = "2026-11-10T01:02:03.000Z"): RollupSource => ({
  groups,
  statistics: { elapsed_ms: 7.25, rows_read: 123.5, bytes_read: 2048.5 },
  queryCompletedAt: when,
});
type Lease = { hourId: string; snapshotId: string; owner: string; fence: number };
let DB: Awaited<ReturnType<typeof createTestD1>>;
beforeEach(async () => {
  DB = await createTestD1();
});
afterEach(() => DB.close());

async function lease(attempt: 1 | 2 = 1, scope = identity): Promise<Lease> {
  const acquired = await acquireRollup(DB, scope, attempt, "store-test-version");
  expect(acquired.ok).toBe(true);
  if (!acquired.ok) throw new Error("test lease acquisition failed");
  return acquired.lease;
}
async function build(l: Lease, s = source()) {
  expect(await recordRollupSource(DB, l, s)).toEqual({ ok: true });
  expect(await writeRollupGroups(DB, l, s.groups)).toEqual({ ok: true });
}
async function published(s = source()) {
  const l = await lease();
  await build(l, s);
  expect(await publishRollup(DB, l)).toEqual({ ok: true });
  return l;
}
const count = (table: string) => Number(DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);

describe("#255 migrated immutable D1 snapshot store", () => {
  it("runs the complete migration chain and keeps synthetic 20-digit IDs as exact TEXT without object foreign keys", async () => {
    const l = await published();
    const hour = DB.raw
      .prepare("SELECT campaign_id, typeof(campaign_id) AS kind FROM progression_rollup_hours WHERE id=?")
      .get(l.hourId);
    const row = DB.raw
      .prepare(
        "SELECT flow_id, landing_id, typeof(flow_id) AS kind FROM progression_stats_hourly WHERE snapshot_id=? AND actual_offer_id='' ",
      )
      .get(l.snapshotId);
    expect(hour).toMatchObject({ campaign_id: identity.campaignId, kind: "text" });
    expect(row).toMatchObject({ flow_id: flowId, landing_id: "24600000000000000003", kind: "text" });
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM campaigns").get().n).toBe(0);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM flows").get().n).toBe(0);
    expect(count("progression_rollup_hours")).toBe(1);
    expect(count("progression_rollup_snapshots")).toBe(1);
  });

  it("reads an absent manifest with exactly one SELECT and no writes/batches", async () => {
    const prepare = vi.fn(DB.prepare);
    const batch = vi.fn(DB.batch);
    const result = await readRollup({ ...DB, prepare, batch }, identity, flowId);
    expect(result).toMatchObject({
      state: "not_published",
      reason: null,
      counts: null,
      published: null,
      latestAttempt: null,
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare.mock.calls[0]?.[0]).toMatch(/^\s*(WITH|SELECT)\b/i);
    expect(batch).not.toHaveBeenCalled();
    expect(count("progression_rollup_hours")).toBe(0);
  });

  it("retains REAL sampled counts and computes CTR at read time, including ratios over 100%", async () => {
    const l = await published();
    const result = await readRollup(DB, identity, flowId);
    expect(result).toMatchObject({
      state: "published",
      reason: null,
      counts: { events: 6.25, lpViews: 2.5, lpClicks: 3.75, offerVisits: 3.75, lpCtr: 150 },
      published: {
        snapshotId: l.snapshotId,
        fence: 1,
        groupCount: 2,
        queryCompletedAt: source().queryCompletedAt,
        statistics: source().statistics,
        workerVersion: "store-test-version",
      },
      staleDueToLatestAttemptFailure: false,
    });
  });

  it("distinguishes a valid published empty query from pending or failure; zero denominator stays null", async () => {
    const l = await lease();
    expect(await readRollup(DB, identity, flowId)).toMatchObject({ state: "pending", counts: null, published: null });
    await build(l, source([]));
    expect(await publishRollup(DB, l)).toEqual({ ok: true });
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      state: "published",
      counts: { events: 0, lpViews: 0, lpClicks: 0, offerVisits: 0, lpCtr: null },
      published: { groupCount: 0 },
    });
  });

  it("isolates the complete seven-part hour identity and never creates records on a read", async () => {
    await published();
    const alternatives = [
      { namespace: "synthetic:b3a:255:other" },
      { resourceRole: "production" },
      { eventSchema: "progression.v2" },
      { timeAxis: "event-time" },
      { campaignId: "24600000000000000009" },
      { captureGeneration: "probe:61107141-7c75-4592-9daf-c34980a0ac2b" },
      { hourStartUtc: "2026-11-09T21:00:00.000Z" },
    ];
    for (const alternative of alternatives) {
      const result = await readRollup(DB, { ...identity, ...alternative } as RollupIdentity, flowId);
      expect(result.counts).toBeNull();
      expect(result.published).toBeNull();
    }
    expect(count("progression_rollup_hours")).toBe(1);
  });

  it("reserves slots durably, denies slot2 before a real slot1 publication, and denies concurrent/replayed slot1", async () => {
    expect(await acquireRollup(DB, identity, 2, null)).toMatchObject({ ok: false, code: "quota_exhausted" });
    expect(count("progression_rollup_snapshots")).toBe(0);
    const outcomes = await Promise.all([acquireRollup(DB, identity, 1, null), acquireRollup(DB, identity, 1, null)]);
    expect(outcomes.filter((r) => r.ok)).toHaveLength(1);
    expect(outcomes.filter((r) => !r.ok)).toHaveLength(1);
    expect(count("progression_rollup_snapshots")).toBe(1);
    const success = outcomes.find((r) => r.ok);
    if (!success?.ok) throw new Error("missing winner");
    await failRollup(DB, success.lease, "source_query_failed");
    expect(await acquireRollup(DB, identity, 1, null)).toMatchObject({ ok: false, code: "quota_exhausted" });
    expect(await acquireRollup(DB, identity, 2, null)).toMatchObject({ ok: false, code: "quota_exhausted" });
    expect(count("progression_rollup_snapshots")).toBe(1);
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      state: "unavailable",
      counts: null,
      published: null,
      latestAttempt: { state: "failed", failureCode: "source_query_failed" },
    });
  });

  it("recomputes through a new snapshot and replaces old groups instead of adding or retaining disappeared groups", async () => {
    const first = await published();
    const second = await lease(2);
    expect(second.snapshotId).not.toBe(first.snapshotId);
    expect(second.fence).toBeGreaterThan(first.fence);
    const secondSource = source([offer(1.25)], "2026-11-10T01:03:04.000Z");
    await build(second, secondSource);
    const during = await readRollup(DB, identity, flowId);
    expect(during).toMatchObject({
      counts: { lpViews: 2.5, offerVisits: 3.75 },
      published: { snapshotId: first.snapshotId, queryCompletedAt: source().queryCompletedAt },
      latestAttempt: { snapshotId: second.snapshotId, state: "building" },
    });
    expect(await publishRollup(DB, second)).toEqual({ ok: true });
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      counts: { events: 1.25, lpViews: 0, lpClicks: 1.25, offerVisits: 1.25, lpCtr: null },
      published: { snapshotId: second.snapshotId, groupCount: 1, queryCompletedAt: secondSource.queryCompletedAt },
    });
    expect(count("progression_stats_hourly")).toBe(3);
    expect(await acquireRollup(DB, identity, 2, null)).toMatchObject({ ok: false, code: "quota_exhausted" });
    expect(count("progression_rollup_snapshots")).toBe(2);
  });

  it("keeps the old source/count generation when a later attempt fails", async () => {
    const first = await published();
    const second = await lease(2);
    await recordRollupSource(DB, second, source([], "2026-11-10T02:03:04.000Z"));
    await failRollup(DB, second, "write_failed");
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      state: "published",
      counts: { lpViews: 2.5, offerVisits: 3.75 },
      published: { snapshotId: first.snapshotId, queryCompletedAt: source().queryCompletedAt },
      latestAttempt: { snapshotId: second.snapshotId, state: "failed", failureCode: "write_failed" },
      staleDueToLatestAttemptFailure: true,
    });
  });

  it("bounds count inserts to 50 statements per chunk with fewer than100 binds and checks every result", async () => {
    const l = await lease();
    const groups = Array.from({ length: 1000 }, (_, i) => group({ sourceId: String(i + 1) }));
    const batch = vi.fn(DB.batch);
    await recordRollupSource(DB, l, source(groups));
    expect(await writeRollupGroups({ ...DB, batch }, l, groups)).toEqual({ ok: true });
    expect(batch).toHaveBeenCalledTimes(20);
    for (const call of batch.mock.calls) expect(call[0]).toHaveLength(50);
    expect(count("progression_stats_hourly")).toBe(1000);
    expect(await publishRollup(DB, l)).toEqual({ ok: true });
  });

  it("leaves chunk1 unpublished when chunk2 fails and preserves the old published pointer", async () => {
    const first = await published();
    const second = await lease(2);
    const groups = Array.from({ length: 51 }, (_, i) => group({ sourceId: String(i + 1) }));
    await recordRollupSource(DB, second, source(groups));
    DB.raw.exec(
      `CREATE TRIGGER test_chunk_failure BEFORE INSERT ON progression_stats_hourly WHEN NEW.source_id='51' BEGIN SELECT RAISE(ABORT, 'test chunk failure'); END`,
    );
    expect(await writeRollupGroups(DB, second, groups)).toMatchObject({ ok: false, code: "write_failed" });
    expect(count("progression_stats_hourly")).toBe(52);
    expect(await publishRollup(DB, second)).toMatchObject({ ok: false });
    await failRollup(DB, second, "write_failed");
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      published: { snapshotId: first.snapshotId },
      counts: { lpViews: 2.5, offerVisits: 3.75 },
    });
  });

  it("rejects expired A writes, publication and release after a higher fence B is installed in actual SQLite", async () => {
    const a = await lease();
    await recordRollupSource(DB, a, source());
    // Diagnostic slots remain bounded. Raw SQL models a future independent owner takeover only in this local test.
    const b = { snapshotId: crypto.randomUUID(), owner: crypto.randomUUID(), fence: a.fence + 1 };
    DB.raw
      .prepare(
        "UPDATE progression_rollup_hours SET fence=?,lease_owner=?,lease_expires_at='2099-01-01T00:00:00.000Z',latest_attempt_id=? WHERE id=?",
      )
      .run(b.fence, b.owner, b.snapshotId, a.hourId);
    expect(await writeRollupGroups(DB, a, source().groups)).toMatchObject({ ok: false, code: "lease_lost" });
    expect(await publishRollup(DB, a)).toMatchObject({ ok: false, code: "lease_lost" });
    await failRollup(DB, a, "lease_lost");
    expect(
      DB.raw
        .prepare("SELECT fence,lease_owner,latest_attempt_id FROM progression_rollup_hours WHERE id=?")
        .get(a.hourId),
    ).toMatchObject({ fence: b.fence, lease_owner: b.owner, latest_attempt_id: b.snapshotId });
    expect(count("progression_stats_hourly")).toBe(0);
  });

  it("derives an expired building lease without repairing storage or replacing old published counts", async () => {
    const first = await published();
    const second = await lease(2);
    DB.raw
      .prepare("UPDATE progression_rollup_hours SET lease_expires_at='2000-01-01T00:00:00.000Z' WHERE id=?")
      .run(second.hourId);
    const prepare = vi.fn(DB.prepare);
    expect(await readRollup({ ...DB, prepare }, identity, flowId)).toMatchObject({
      state: "published",
      published: { snapshotId: first.snapshotId },
      latestAttempt: { state: "building", leaseExpired: true },
      staleDueToLatestAttemptFailure: true,
    });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(
      DB.raw.prepare("SELECT state FROM progression_rollup_snapshots WHERE id=?").get(second.snapshotId).state,
    ).toBe("building");
    expect(await recordRollupSource(DB, second, source())).toMatchObject({ ok: false, code: "lease_lost" });
  });

  it("rolls the complete final publication back when the header update statement throws", async () => {
    const first = await published();
    const second = await lease(2);
    await build(second, source([]));
    DB.raw.exec(
      "CREATE TRIGGER test_publish_failure BEFORE UPDATE OF state ON progression_rollup_snapshots WHEN NEW.state='published' AND OLD.diagnostic_slot=2 BEGIN SELECT RAISE(ABORT, 'test publish failure'); END",
    );
    expect(await publishRollup(DB, second)).toMatchObject({ ok: false, code: "publication_unknown" });
    expect(
      DB.raw
        .prepare("SELECT published_snapshot_id,lease_owner FROM progression_rollup_hours WHERE id=?")
        .get(second.hourId),
    ).toMatchObject({ published_snapshot_id: first.snapshotId, lease_owner: second.owner });
    expect(
      DB.raw.prepare("SELECT state FROM progression_rollup_snapshots WHERE id=?").get(second.snapshotId).state,
    ).toBe("building");
  });

  it("never overwrites a published snapshot when the transport throws after the transaction actually committed", async () => {
    const l = await lease();
    await build(l);
    const batch = vi.fn(async (statements: D1PreparedStatement[]) => {
      await DB.batch(statements);
      throw new Error("simulated response lost after commit");
    });
    expect(await publishRollup({ ...DB, batch }, l)).toMatchObject({ ok: false, code: "publication_unknown" });
    expect(batch).toHaveBeenCalledTimes(1);
    await failRollup(DB, l, "publication_unknown");
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      state: "published",
      published: { snapshotId: l.snapshotId },
      counts: { lpViews: 2.5 },
    });
  });

  it("refuses missing, wrong-hour, unpublished and row-count-corrupt pointers rather than falling back to another snapshot", async () => {
    const first = await published();
    DB.raw.prepare("UPDATE progression_rollup_hours SET published_snapshot_id='missing' WHERE id=?").run(first.hourId);
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      state: "unavailable",
      reason: "invalid_snapshot",
      counts: null,
    });
    DB.raw
      .prepare("UPDATE progression_rollup_hours SET published_snapshot_id=? WHERE id=?")
      .run(first.snapshotId, first.hourId);
    DB.raw
      .prepare("DELETE FROM progression_stats_hourly WHERE snapshot_id=? AND actual_offer_id='' ")
      .run(first.snapshotId);
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      state: "unavailable",
      reason: "invalid_snapshot",
      counts: null,
    });
  });

  it("checks the full snapshot group count independently from the selected Flow", async () => {
    const foreignFlow = "24600000000000000009";
    const l = await published(source([group(), offer(), group({ flowId: foreignFlow })]));
    expect(await readRollup(DB, identity, foreignFlow)).toMatchObject({
      counts: { lpViews: 2.5, offerVisits: 0 },
      published: { groupCount: 3 },
    });
    DB.raw
      .prepare("DELETE FROM progression_stats_hourly WHERE snapshot_id=? AND flow_id=?")
      .run(l.snapshotId, foreignFlow);
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      state: "unavailable",
      reason: "invalid_snapshot",
      counts: null,
    });
  });

  it("does not rewrite recorded source metadata or allow inserts after publication", async () => {
    const l = await lease();
    const s = source();
    expect(await recordRollupSource(DB, l, s)).toEqual({ ok: true });
    expect(await recordRollupSource(DB, l, source([], "2026-11-10T03:04:05.000Z"))).toMatchObject({ ok: false });
    expect(await writeRollupGroups(DB, l, s.groups)).toEqual({ ok: true });
    expect(await publishRollup(DB, l)).toEqual({ ok: true });
    expect(await writeRollupGroups(DB, l, [group({ sourceId: "99" })])).toMatchObject({
      ok: false,
      code: "lease_lost",
    });
    expect(await recordRollupSource(DB, l, source([]))).toMatchObject({ ok: false });
    await failRollup(DB, l, "write_failed");
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      published: { queryCompletedAt: s.queryCompletedAt },
      latestAttempt: { state: "published", failureCode: null },
    });
  });

  it("rejects a group overflow before any chunk and never treats conditional zero changes as success", async () => {
    const l = await lease();
    const groups = Array.from({ length: 1001 }, (_, i) => group({ sourceId: String(i + 1) }));
    expect(await writeRollupGroups(DB, l, groups)).toMatchObject({ ok: false, code: "group_overflow" });
    expect(count("progression_stats_hourly")).toBe(0);
    expect(await publishRollup(DB, l)).toMatchObject({ ok: false });
    const badLease = { ...l, fence: l.fence + 1 };
    expect(await recordRollupSource(DB, badLease, source())).toMatchObject({ ok: false, code: "lease_lost" });
    expect(await writeRollupGroups(DB, badLease, source().groups)).toMatchObject({ ok: false, code: "lease_lost" });
  });

  it("stops before a chunk after the soft deadline without claiming an in-flight write was canceled", async () => {
    const l = await lease();
    await recordRollupSource(DB, l, source());
    const batch = vi.fn(DB.batch);
    expect(await writeRollupGroups({ ...DB, batch }, l, source().groups, Date.now() - 1)).toMatchObject({
      ok: false,
      code: "deadline_exceeded",
    });
    expect(batch).not.toHaveBeenCalled();
    expect(count("progression_stats_hourly")).toBe(0);
  });

  it("does not begin publication CAS if candidate inspection crosses the soft deadline", async () => {
    const l = await lease();
    await build(l);
    let now = Date.now();
    const deadlineAt = now + 20_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    const prepare = (sql: string) => {
      const statement = DB.prepare(sql);
      if (!sql.includes("SELECT s.expected_group_count,")) return statement;
      return {
        bind: (...params: unknown[]) => {
          const bound = statement.bind(...params);
          return {
            all: async () => {
              const result = await bound.all();
              now += 21_000;
              return result;
            },
          };
        },
      };
    };
    const batch = vi.fn(DB.batch);
    const publishBeforeDeadline: (
      db: D1Database,
      lease: Lease,
      deadlineAt: number,
    ) => ReturnType<typeof publishRollup> = publishRollup;
    try {
      expect(await publishBeforeDeadline({ ...DB, prepare, batch }, l, deadlineAt)).toEqual({
        ok: false,
        code: "deadline_exceeded",
      });
      expect(batch).not.toHaveBeenCalled();
      expect(DB.raw.prepare("SELECT published_snapshot_id FROM progression_rollup_hours").get()).toEqual({
        published_snapshot_id: null,
      });
    } finally {
      clock.mockRestore();
    }
  });

  it("does not return an unrecognized stored failure string as a public safe code", async () => {
    const l = await lease();
    await failRollup(DB, l, "source_query_failed");
    DB.raw
      .prepare("UPDATE progression_rollup_snapshots SET failure_code='unsafe-storage-detail' WHERE id=?")
      .run(l.snapshotId);
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      state: "unavailable",
      reason: "invalid_snapshot",
      counts: null,
      latestAttempt: null,
    });
  });

  it("rejects inconsistent published counters even when row count and every scalar remain valid", async () => {
    const l = await published();
    DB.raw
      .prepare("UPDATE progression_stats_hourly SET events=999 WHERE snapshot_id=? AND actual_offer_id='' ")
      .run(l.snapshotId);
    expect(await readRollup(DB, identity, flowId)).toMatchObject({
      state: "unavailable",
      reason: "invalid_snapshot",
      counts: null,
      published: null,
    });
  });

  const unsafeSources = [
    ["relative-tolerance mismatch", () => [group({ events: 1e-9, lpViews: 1e-12 })]],
    [
      "two individually safe LP groups overflow the hour",
      () => {
        const n = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1;
        return [group({ events: n, lpViews: n }), group({ sourceId: "2", events: n, lpViews: n })];
      },
    ],
    [
      "small groups cannot disappear from safe-integer admission",
      () => [
        group({ events: Number.MAX_SAFE_INTEGER - 5, lpViews: Number.MAX_SAFE_INTEGER - 5 }),
        ...Array.from({ length: 999 }, (_, i) => ({
          ...offer(0.01),
          sourceId: String(i + 1),
          groupKey: JSON.stringify([
            flowId,
            "24600000000000000003",
            "24600000000000000004",
            String(i + 1),
            revision,
            "before",
            true,
          ]),
        })),
      ],
    ],
  ] as const;

  it.each(unsafeSources)(
    "rejects %s before a count chunk and retains the complete slot1 publication",
    async (_name, makeGroups) => {
      const first = await published();
      const before = await readRollup(DB, identity, flowId);
      const second = await lease(2);
      const groups = makeGroups();
      expect(await recordRollupSource(DB, second, source(groups))).toEqual({ ok: true });
      const batch = vi.fn(DB.batch);
      expect(await writeRollupGroups({ ...DB, batch }, second, groups)).toMatchObject({
        ok: false,
        code: "source_invalid_response",
      });
      expect(batch).not.toHaveBeenCalled();
      expect(
        DB.raw.prepare("SELECT COUNT(*) AS n FROM progression_stats_hourly WHERE snapshot_id=?").get(second.snapshotId)
          .n,
      ).toBe(0);
      expect(await publishRollup(DB, second)).toMatchObject({ ok: false });
      const after = await readRollup(DB, identity, flowId);
      expect(after.state).toBe("published");
      expect(after.published).toEqual(before.published);
      expect(after.counts).toEqual(before.counts);
      expect(after.published?.snapshotId).toBe(first.snapshotId);
    },
  );

  it.each(unsafeSources)(
    "rejects persisted %s before final pointer CAS and retains slot1",
    async (_name, makeGroups) => {
      const first = await published();
      const before = await readRollup(DB, identity, flowId);
      const second = await lease(2);
      const groups = makeGroups();
      expect(await recordRollupSource(DB, second, source(groups))).toEqual({ ok: true });
      // Local corruption/fault injection bypasses the public writer to prove the
      // final publication guard validates actual stored rows as well.
      const insert = DB.raw.prepare(`INSERT INTO progression_stats_hourly
      (snapshot_id,group_key,flow_id,landing_id,actual_offer_id,source_id,flow_schema_revision,selection_stage,from_landing,events,lp_views,lp_clicks,offer_visits)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
      for (const row of groups)
        insert.run(
          second.snapshotId,
          row.groupKey,
          row.flowId,
          row.landingId,
          row.actualOfferId,
          row.sourceId,
          row.flowSchemaRevision,
          row.selectionStage,
          row.fromLanding ? 1 : 0,
          row.events,
          row.lpViews,
          row.lpClicks,
          row.offerVisits,
        );
      expect(await publishRollup(DB, second)).toMatchObject({ ok: false, code: "source_invalid_response" });
      const after = await readRollup(DB, identity, flowId);
      expect(after.state).toBe("published");
      expect(after.published).toEqual(before.published);
      expect(after.counts).toEqual(before.counts);
      expect(after.published?.snapshotId).toBe(first.snapshotId);
      expect(
        DB.raw.prepare("SELECT state FROM progression_rollup_snapshots WHERE id=?").get(second.snapshotId).state,
      ).toBe("building");
    },
  );

  it("checks SQLite ratio readability in the final CAS even after candidate inspection", async () => {
    const first = await published();
    const before = await readRollup(DB, identity, flowId);
    const second = await lease(2);
    await build(second);
    const batch = vi.fn(async (statements: D1PreparedStatement[]) => {
      DB.raw
        .prepare(
          "UPDATE progression_stats_hourly SET events=1e-308,lp_views=1e-308 WHERE snapshot_id=? AND actual_offer_id='' ",
        )
        .run(second.snapshotId);
      return DB.batch(statements);
    });
    expect(await publishRollup({ ...DB, batch }, second)).toMatchObject({ ok: false });
    const after = await readRollup(DB, identity, flowId);
    expect(after.published).toEqual(before.published);
    expect(after.counts).toEqual(before.counts);
    expect(after.published?.snapshotId).toBe(first.snapshotId);
  });
});
