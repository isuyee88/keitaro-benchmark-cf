import { afterEach, describe, expect, it, vi } from "vitest";
// @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
const { DatabaseSync } = await import("node:sqlite");
import {
  MAX_ROLLUP_GROUPS,
  isRollupIdentity,
  rollupGroupKey,
  type RollupIdentity,
} from "./progression-rollup-contract";
import {
  buildRollupQuery,
  decodeRollupGroups,
  readRollupSource,
  ROLLUP_QUERY_TIMEOUT_MS,
} from "./progression-rollup-query";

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
const landingId = "24600000000000000003";
const actualOfferId = "24600000000000000004";
const statistics = { elapsed_ms: 3, rows_read: 200, bytes_read: 2048 };
const landing = (changes: Record<string, unknown> = {}) => ({
  flowId,
  landingId,
  actualOfferId: "",
  sourceId: "",
  flowSchemaRevision: "legacy",
  selectionStage: "before",
  fromLanding: 0,
  events: 1,
  lpViews: 1,
  lpClicks: 0,
  offerVisits: 0,
  ...changes,
});
const offer = (changes: Record<string, unknown> = {}) =>
  landing({ actualOfferId, fromLanding: 1, lpViews: 0, lpClicks: 1, offerVisits: 1, ...changes });
const envelope = (data: unknown[] = [landing(), offer()], changes: Record<string, unknown> = {}) => ({
  data,
  rows: data.length,
  statistics,
  ...changes,
});
const invalid = { ok: false, code: "source_invalid_response" };
afterEach(() => vi.useRealTimers());

describe("#255 complete parameterized hourly grouping", () => {
  it("keeps the fixed dataset, complete grouping, physical half-open hour and literal overflow sentinel", () => {
    expect(MAX_ROLLUP_GROUPS).toBe(1000);
    const built = buildRollupQuery(identity);
    expect(built.query).toContain('FROM events.analyticsEngine."keitaro_progression_events_preview"');
    expect(built.params).toEqual({
      since: "2026-11-09T20:00:00.000Z",
      until: "2026-11-09T21:00:00.000Z",
      campaignId: identity.campaignId,
      schema: "progression.v1",
      generation: identity.captureGeneration,
      landingKind: "landing_view",
      offerKind: "offer_visit",
      probePrefix: "probe:%",
    });
    expect(built.query).toContain("timestamp >= $since AND timestamp < $until");
    expect(built.query).toContain("index1 = $campaignId");
    expect(built.query).toContain("blob1 = $schema");
    expect(built.query).toContain("blob12 = $generation");
    expect(built.query).toMatch(/AND blob12 LIKE \$probePrefix/);
    expect(built.query).toContain("GROUP BY blob5, blob6, blob7, blob8, blob10, blob11, double2");
    expect(built.query).toContain("ORDER BY blob5, blob6, blob7, blob8, blob10, blob11, double2");
    expect(built.query.trim()).toMatch(/LIMIT 1001$/);
    expect(built.query).not.toMatch(
      /accountTag|zoneTag|time_range|FORMAT|OFFSET|_sample_interval|ROUND|DISTINCT|COALESCE|\$limit/i,
    );
    expect(built.query).not.toContain("blob9");
    expect(built.query).not.toContain(identity.captureGeneration);
    expect(built.query).not.toContain(identity.campaignId);
  });

  it("keeps business and synthetic prefix policy separate without adding a business invocation path", () => {
    const built = buildRollupQuery({
      ...identity,
      namespace: "business:trusted-test",
      resourceRole: "production",
      captureGeneration: "trusted-generation",
    });
    expect(built.query).toContain('events.analyticsEngine."keitaro_progression_events"');
    expect(built.query).toContain("AND blob12 NOT LIKE $probePrefix");
    expect(built.query).not.toMatch(/AND blob12 LIKE \$probePrefix/);
  });

  it("executes generated complete grouping and predicates in actual local SQLite", () => {
    // Only the platform table reference changes. This exercises relational
    // expressions locally and does not claim Analytics SQL cloud syntax proof.
    const db = new DatabaseSync(":memory:");
    try {
      db.exec(`CREATE TABLE progression_events (
        timestamp TEXT, index1 TEXT, blob1 TEXT, blob2 TEXT, blob5 TEXT,
        blob6 TEXT, blob7 TEXT, blob8 TEXT, blob10 TEXT, blob11 TEXT,
        blob12 TEXT, double2 REAL
      )`);
      const insert = db.prepare("INSERT INTO progression_events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
      const base = {
        timestamp: identity.hourStartUtc,
        campaign: identity.campaignId,
        schema: "progression.v1",
        kind: "offer_visit",
        flow: flowId,
        landing: landingId,
        offer: actualOfferId,
        source: "",
        revision: "legacy",
        stage: "before",
        generation: identity.captureGeneration,
        fromLanding: 1,
      };
      const add = (changes: Partial<typeof base> = {}) => {
        const row = { ...base, ...changes };
        insert.run(
          row.timestamp,
          row.campaign,
          row.schema,
          row.kind,
          row.flow,
          row.landing,
          row.offer,
          row.source,
          row.revision,
          row.stage,
          row.generation,
          row.fromLanding,
        );
      };
      add({ kind: "landing_view", offer: "", fromLanding: 0 });
      add();
      add(); // A repeated CTA remains a distinct observation.
      add({ landing: "", fromLanding: 0 });
      add({ flow: "4", source: "5", stage: "after" });
      add({ revision: "123e4567-e89b-42d3-a456-426614174000" });
      for (const changes of [
        { timestamp: "2026-11-09T21:00:00.000Z" },
        { timestamp: "2026-11-09T19:59:59.999Z" },
        { campaign: "6" },
        { schema: "progression.v2" },
        { kind: "other" },
        { generation: "probe:another-generation" },
        { generation: "trusted-generation" },
      ])
        add(changes);
      const built = buildRollupQuery(identity);
      const sql = built.query.replace(/FROM events\.analyticsEngine\."[^"]+"/, "FROM progression_events");
      const rows = db
        .prepare(sql)
        // @ts-ignore Worker typecheck excludes Node types; vitest runs this in Node.
        .all((built.params ?? {}) as unknown as Record<string, import("node:sqlite").SQLInputValue>);
      const decoded = decodeRollupGroups(envelope(rows));
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) return;
      expect(decoded.groups).toHaveLength(5);
      expect(decoded.groups.reduce((sum, group) => sum + group.events, 0)).toBe(6);
      expect(decoded.groups.reduce((sum, group) => sum + group.lpViews, 0)).toBe(1);
      expect(decoded.groups.reduce((sum, group) => sum + group.lpClicks, 0)).toBe(4);
      expect(decoded.groups.reduce((sum, group) => sum + group.offerVisits, 0)).toBe(5);
      expect(
        decoded.groups.some(
          (group) => group.flowId === "4" && group.sourceId === "5" && group.selectionStage === "after",
        ),
      ).toBe(true);
      expect(decoded.groups.some((group) => group.landingId === "" && !group.fromLanding && group.lpClicks === 0)).toBe(
        true,
      );
    } finally {
      db.close();
    }
  });
});

describe("#255 bounded identity and complete group keys", () => {
  it("preserves canonical 20-digit decimal identities and a canonical UTC hour", () => {
    expect(isRollupIdentity(identity)).toBe(true);
    expect(buildRollupQuery(identity).params).toMatchObject({ campaignId: "24600000000000000001" });
  });
  it.each([
    { namespace: "" },
    { namespace: "arbitrary" },
    { namespace: "synthetic:" + "x".repeat(200) },
    { namespace: "synthetic:bad\nkey" },
    { resourceRole: "staging" },
    { resourceRole: "__proto__" },
    { eventSchema: "progression.v2" },
    { timeAxis: "event-time" },
    { campaignId: "01" },
    { campaignId: "0" },
    { campaignId: Number("24600000000000000001") },
    { campaignId: "1".repeat(21) },
    { campaignId: "1' OR 1=1" },
    { captureGeneration: "" },
    { captureGeneration: "probe:" },
    { captureGeneration: "trusted-generation" },
    { namespace: "business:trusted-test" },
    { hourStartUtc: "2026-11-09T20:01:00.000Z" },
    { hourStartUtc: "2026-11-09T20:00:00Z" },
    { hourStartUtc: "2026-11-09T20:00:00.001Z" },
    { hourStartUtc: "2026-02-30T20:00:00.000Z" },
    { hourStartUtc: "2026-11-09T20:00:00.000+00:00" },
  ])("rejects unsafe identity before building a query: %j", (changes) => {
    const bad = { ...identity, ...changes };
    expect(isRollupIdentity(bad)).toBe(false);
    expect(() => buildRollupQuery(bad as RollupIdentity)).toThrow("invalid rollup identity");
  });
  it.each([null, [], {}, "identity", true])("rejects a non-record/incomplete identity: %j", (value) => {
    expect(isRollupIdentity(value)).toBe(false);
  });
  it("encodes each complete dimension tuple without ambiguous concatenation", () => {
    const dimensions = {
      flowId,
      landingId,
      actualOfferId,
      sourceId: "",
      flowSchemaRevision: "legacy",
      selectionStage: "before" as const,
      fromLanding: true,
    };
    const key = rollupGroupKey(dimensions);
    expect(JSON.parse(key)).toEqual([flowId, landingId, actualOfferId, "", "legacy", "before", true]);
    const variants = [
      { flowId: "7" },
      { landingId: "8" },
      { actualOfferId: "9" },
      { sourceId: "10" },
      { flowSchemaRevision: "123e4567-e89b-42d3-a456-426614174000" },
      { selectionStage: "after" as const },
      { fromLanding: false },
    ];
    expect(new Set([key, ...variants.map((change) => rollupGroupKey({ ...dimensions, ...change }))]).size).toBe(8);
  });
});

describe("#255 strict all-or-nothing group decoder", () => {
  it("decodes sampled fractions and keeps large IDs as text without mutating the response", () => {
    const data = [
      landing({ events: "1.25", lpViews: "1.25" }),
      offer({ events: "3.25", lpClicks: "3.25", offerVisits: "3.25", fromLanding: "1" }),
    ];
    const input = envelope(data, { statistics: { elapsed_ms: "3.5", rows_read: "2e2", bytes_read: "2048" } });
    const before = JSON.stringify(input);
    const result = decodeRollupGroups(input);
    expect(result).toMatchObject({
      ok: true,
      groups: [
        {
          flowId,
          landingId,
          actualOfferId: "",
          fromLanding: false,
          events: 1.25,
          lpViews: 1.25,
          lpClicks: 0,
          offerVisits: 0,
        },
        {
          flowId,
          landingId,
          actualOfferId,
          fromLanding: true,
          events: 3.25,
          lpViews: 0,
          lpClicks: 3.25,
          offerVisits: 3.25,
        },
      ],
      statistics: { elapsed_ms: 3.5, rows_read: 200, bytes_read: 2048 },
    });
    if (result.ok) {
      expect(result.groups[0].groupKey).toEqual(rollupGroupKey(result.groups[0]));
      expect((100 * result.groups[1].lpClicks) / result.groups[0].lpViews).toBe(260);
      expect(result.groups[0]).not.toBe(input.data[0]);
    }
    expect(JSON.stringify(input)).toBe(before);
  });
  it("accepts only an explicit successful empty envelope as an empty snapshot", () => {
    expect(decodeRollupGroups(envelope([]))).toEqual({ ok: true, groups: [], statistics });
    expect(decodeRollupGroups({ data: [], rows: 0 })).toEqual(invalid);
  });
  it("rejects finite sampled counts whose derived Flow CTR would be infinite", () => {
    expect(decodeRollupGroups(envelope([landing({ events: 1e-320, lpViews: 1e-320 }), offer()]))).toEqual(invalid);
  });
  it("does not hide inconsistent tiny sampled counts behind an absolute tolerance", () => {
    expect(decodeRollupGroups(envelope([landing({ events: 1e-320, lpViews: 1e-321 })]))).toEqual(invalid);
  });
  it("keeps direct offers and an absent optional source valid", () => {
    expect(decodeRollupGroups(envelope([offer({ landingId: "", fromLanding: 0, lpClicks: 0 })]))).toMatchObject({
      ok: true,
      groups: [{ fromLanding: false, landingId: "", lpClicks: 0, offerVisits: 1 }],
    });
  });
  it("accepts all 1000 groups and rejects an overflow sentinel without returning partial groups", () => {
    const rows = Array.from({ length: MAX_ROLLUP_GROUPS + 1 }, (_, i) => landing({ sourceId: String(i + 1) }));
    const accepted = decodeRollupGroups(envelope(rows.slice(0, MAX_ROLLUP_GROUPS)));
    expect(accepted.ok).toBe(true);
    if (accepted.ok) expect(accepted.groups).toHaveLength(1000);
    expect(decodeRollupGroups(envelope(rows))).toEqual({ ok: false, code: "group_overflow" });
    expect(decodeRollupGroups(envelope([...rows, landing({ sourceId: "1002" })]))).toEqual(invalid);
  });
  it.each([
    null,
    undefined,
    [],
    {},
    { data: null, rows: 0, statistics },
    { data: [], rows: "0", statistics },
    { data: [], rows: -1, statistics },
    { data: [], rows: 0.5, statistics },
    { data: [], rows: 1, statistics },
    { data: [landing()], rows: 0, statistics },
    { data: [null], rows: 1, statistics },
    { data: [1], rows: 1, statistics },
    { data: [[]], rows: 1, statistics },
    { data: [landing()], rows: 1, statistics: null },
    { data: [landing()], rows: 1, statistics: [] },
    { data: [landing()], rows: 1, statistics: { rows_read: 1, bytes_read: 2 } },
    { data: [landing()], rows: 1, statistics: { elapsed_ms: 1, rows_read: -1, bytes_read: 2 } },
    { data: [landing()], rows: 1, statistics: { elapsed_ms: 1, rows_read: 1, bytes_read: Infinity } },
    { data: [landing()], rows: 1, statistics: { elapsed_ms: "bad", rows_read: 1, bytes_read: 2 } },
  ])("does not coerce malformed envelopes to success: %j", (input) => {
    expect(decodeRollupGroups(input)).toEqual(invalid);
  });
  it.each([
    { flowId: "" },
    { flowId: "0" },
    { flowId: "01" },
    { flowId: 42 },
    { flowId: "9".repeat(21) },
    { landingId: "01" },
    { actualOfferId: "bad" },
    { sourceId: "1:2" },
    { flowSchemaRevision: "anything" },
    { flowSchemaRevision: "" },
    { selectionStage: "later" },
    { fromLanding: 2 },
    { fromLanding: true },
    { events: 0, lpViews: 0 },
    { events: -1 },
    { events: NaN },
    { events: Infinity },
    { events: Number.MAX_SAFE_INTEGER + 1 },
    { events: " 1" },
    { events: "+1" },
    { events: "01" },
    { events: "0x01" },
    { events: "1e309" },
    { events: null },
    { events: undefined },
    { events: 2 },
    { lpViews: -1 },
    { lpViews: null },
    { lpClicks: 1 },
    { offerVisits: 1 },
    { landingId: "" },
    { actualOfferId, lpViews: 1 },
  ])("rejects one invalid dimension/count without publishing valid neighbors: %j", (changes) => {
    expect(decodeRollupGroups(envelope([offer(), landing(changes)]))).toEqual(invalid);
  });
  it.each([
    { actualOfferId: "" },
    { fromLanding: 0 },
    { landingId: "" },
    { lpClicks: 2 },
    { lpViews: 1, events: 2 },
    { lpClicks: 0.5 },
  ])("rejects impossible Offer grouping semantics: %j", (changes) => {
    expect(decodeRollupGroups(envelope([offer(changes)]))).toEqual(invalid);
  });
  it("rejects duplicate complete groups rather than silently deduplicating or summing", () => {
    expect(decodeRollupGroups(envelope([landing(), landing()]))).toEqual(invalid);
  });
  it("allows UUID revisions and separate rows for every changed dimension", () => {
    const rows = [
      landing(),
      landing({ flowId: "2" }),
      landing({ landingId: "3" }),
      landing({ sourceId: "4" }),
      landing({ selectionStage: "after" }),
      landing({ flowSchemaRevision: "123e4567-e89b-42d3-a456-426614174000" }),
      offer(),
      offer({ actualOfferId: "5" }),
    ];
    const result = decodeRollupGroups(envelope(rows));
    expect(result.ok).toBe(true);
    if (result.ok) expect(new Set(result.groups.map((group) => group.groupKey)).size).toBe(rows.length);
  });
  it.each([false, true])("rejects safe-per-row counts whose hour or Flow total overflows; sameFlow=%j", (sameFlow) => {
    const half = Math.floor(Number.MAX_SAFE_INTEGER / 2) + 1;
    const rows = [
      landing({ events: half, lpViews: half }),
      landing({ flowId: sameFlow ? flowId : "2", sourceId: "3", events: half, lpViews: half }),
    ];
    expect(decodeRollupGroups(envelope(rows))).toEqual(invalid);
  });
  it.each([false, true])("does not lose sampled fractions near the aggregate ceiling; sameFlow=%j", (sameFlow) => {
    const rows = [
      landing({ events: Number.MAX_SAFE_INTEGER - 5, lpViews: Number.MAX_SAFE_INTEGER - 5 }),
      ...Array.from({ length: 999 }, (_, i) =>
        offer({
          flowId: sameFlow ? flowId : "2",
          sourceId: String(i + 1),
          events: 0.01,
          lpClicks: 0.01,
          offerVisits: 0.01,
        }),
      ),
    ];
    expect(decodeRollupGroups(envelope(rows))).toEqual(invalid);
  });
  it("rejects an exact sum just above the ceiling even if its rounded double equals the ceiling", () => {
    expect(Number.MAX_SAFE_INTEGER + 0.01).toBe(Number.MAX_SAFE_INTEGER);
    expect(
      decodeRollupGroups(
        envelope([
          landing({ events: Number.MAX_SAFE_INTEGER, lpViews: Number.MAX_SAFE_INTEGER }),
          offer({ events: 0.01, lpClicks: 0.01, offerVisits: 0.01 }),
        ]),
      ),
    ).toEqual(invalid);
  });
  it("keeps the exact safe integer boundary and representable subnormal counts valid", () => {
    expect(
      decodeRollupGroups(envelope([landing({ events: Number.MAX_SAFE_INTEGER, lpViews: Number.MAX_SAFE_INTEGER })])).ok,
    ).toBe(true);
    expect(decodeRollupGroups(envelope([landing({ events: Number.MIN_VALUE, lpViews: Number.MIN_VALUE })])).ok).toBe(
      true,
    );
  });
});

describe("#255 one bounded source read without retries or writes", () => {
  it("uses one real binding call and returns its own completion time/statistics", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-10T01:02:03.004Z"));
    const query = vi.fn().mockResolvedValue(envelope());
    const result = await readRollupSource({ query } as unknown as AnalyticsSQLBinding, identity);
    expect(query).toHaveBeenCalledExactlyOnceWith(buildRollupQuery(identity));
    expect(result).toMatchObject({ ok: true, source: { statistics, queryCompletedAt: "2026-11-10T01:02:03.004Z" } });
    if (result.ok) expect(result.source.groups).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("returns binding missing before calling a source", async () => {
    expect(await readRollupSource(undefined, identity)).toEqual({ ok: false, code: "source_binding_missing" });
    expect(await readRollupSource({} as AnalyticsSQLBinding, identity)).toEqual({
      ok: false,
      code: "source_binding_missing",
    });
  });
  it("returns a safe failure when the source throws without exposing SQL/errors", async () => {
    const query = vi.fn().mockRejectedValue(new Error("private token/account SQL internal"));
    const result = await readRollupSource({ query } as unknown as AnalyticsSQLBinding, identity);
    expect(result).toEqual({ ok: false, code: "source_query_failed" });
    expect(query).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toMatch(/private|token|account|SQL/);
  });
  it("keeps malformed source and overflow distinct, without a retry", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce(envelope(Array.from({ length: 1001 }, (_, i) => landing({ sourceId: String(i + 1) }))));
    expect(await readRollupSource({ query } as unknown as AnalyticsSQLBinding, identity)).toEqual(invalid);
    expect(await readRollupSource({ query } as unknown as AnalyticsSQLBinding, identity)).toEqual({
      ok: false,
      code: "group_overflow",
    });
    expect(query).toHaveBeenCalledTimes(2);
  });
  it("ends local waiting at four seconds without retrying or claiming backend cancellation", async () => {
    vi.useFakeTimers();
    expect(ROLLUP_QUERY_TIMEOUT_MS).toBe(4000);
    const query = vi.fn().mockReturnValue(new Promise(() => {}));
    const read = readRollupSource({ query } as unknown as AnalyticsSQLBinding, identity);
    await vi.advanceTimersByTimeAsync(3999);
    const completed = vi.fn();
    void read.then(completed);
    await Promise.resolve();
    expect(completed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await read).toEqual({ ok: false, code: "source_timeout" });
    expect(query).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });
  it("rejects invalid context before issuing any source query", async () => {
    const query = vi.fn();
    expect(
      await readRollupSource({ query } as unknown as AnalyticsSQLBinding, { ...identity, campaignId: "01" }),
    ).toEqual(invalid);
    expect(query).not.toHaveBeenCalled();
  });
});
