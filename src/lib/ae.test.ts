import { expect, it, vi } from "vitest";
import { CLICK_PHASE_MS_CAP, writeClickDataPoint, type ClickAnalyticsRow } from "./ae";
import { CLICK_BLOB_SOFT_LIMIT, utf8Length } from "../../shared/click-field-registry";
import { mapClickRows } from "./clicks";
const baseRow: ClickAnalyticsRow = {
  campaignId: "campaign",
  clickId: "click",
  offerId: "offer",
  flowId: "flow",
  landingId: "landing",
  sourceId: "source",
  subId: "legacy",
  country: "US",
  device: "desktop",
  os: "linux",
  browser: "chrome",
  isBot: "0",
  referrer: "",
  ts: "2026-11-11T00:00:00Z",
  isUnique: 1,
  cost: 0,
  revenue: 0,
};
it("writes all 10 Sub IDs, preserves indexed first five and roundtrips IPv6", () => {
  const writeDataPoint = vi.fn();
  writeClickDataPoint({ writeDataPoint } as any, {
    campaignId: "1",
    clickId: "id",
    offerId: "2",
    flowId: "",
    landingId: "",
    sourceId: "",
    subId: "legacy",
    country: "US",
    device: "desktop",
    os: "linux",
    browser: "chrome",
    isBot: "0",
    referrer: "",
    ts: new Date().toISOString(),
    isUnique: 1,
    cost: 0,
    revenue: 0,
    subIds: Array.from({ length: 10 }, (_, i) => "sub" + (i + 1)),
    requestContext: { ip: "2001:db8:1234:5678::1234", asn: "64512" },
    context: { subIds: ["must-not-override"] },
  });
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.blobs).toHaveLength(20);
  expect(point.blobs.slice(13, 18)).toEqual(["sub1", "sub2", "sub3", "sub4", "sub5"]);
  expect(point.doubles[4]).toBe(0); // d5 streamUnique（#347）：row 未携带时缺省 0
  expect(point.doubles[5]).toBe(0); // d6 globalUnique（#347 Phase 2）：row 未携带时缺省 0
  expect(point.doubles[7]).toBe(8); // d8 schema v8（新增 d14–d16 分段耗时）
  expect(point.doubles[6]).toBe(0); // d7 bridge-time：row 未携带时缺省 0（TTB_ABSENT）
  // subId1-5 已独立存 b14-b18，b20 JSON 中前 5 位置 null 避免重复占用字节
  expect(JSON.parse(point.blobs[19]).subIds.slice(0, 5)).toEqual([null, null, null, null, null]);
  expect(JSON.parse(point.blobs[19]).subIds.slice(5)).toEqual(["sub6", "sub7", "sub8", "sub9", "sub10"]);
  const [read] = mapClickRows([{ requestContext: point.blobs[18], context: point.blobs[19] }]);
  expect(read.subIds[9]).toBe("sub10");
  expect(read.requestContext.ip).toBe("2001:db8:1234:5678::1234");
});

it("preserves the entire click when only the optional performance projection exceeds the byte budget", () => {
  const writeDataPoint = vi.fn();
  const dataset = { writeDataPoint } as unknown as AnalyticsEngineDataset;
  writeClickDataPoint(dataset, baseRow);
  writeClickDataPoint(dataset, {
    ...baseRow,
    performance: {
      config_loaded_ms: 1,
      ipdb_wait_ms: 0,
      ipdb_wait_mode: "disabled",
      carrier_wait_ms: 0,
      route_ready_ms: 2,
      isolate_first_click: false,
      cache: { value: "界".repeat(CLICK_BLOB_SOFT_LIMIT) },
    },
  });
  expect(writeDataPoint).toHaveBeenCalledTimes(2);
  expect(writeDataPoint.mock.calls[1][0]).toEqual(writeDataPoint.mock.calls[0][0]);
});
it.each(["🤖".repeat(10000), String.fromCharCode(34, 92).repeat(10000)])(
  "bounds aggregate UTF-8 and JSON escape bytes",
  (huge) => {
    const writeDataPoint = vi.fn();
    const row = {
      ...baseRow,
      subIds: Array(10).fill(huge),
      requestContext: { ip: "2001:db8::1", huge },
      context: { huge },
      isUnique: 1,
      cost: 0,
      revenue: 0,
    } as unknown as ClickAnalyticsRow;
    writeClickDataPoint({ writeDataPoint } as any, row);
    const point = writeDataPoint.mock.calls[0][0];
    expect(point.blobs.reduce((sum: number, value: string) => sum + utf8Length(value), 0)).toBeLessThanOrEqual(
      CLICK_BLOB_SOFT_LIMIT,
    );
    expect(utf8Length(point.indexes[0])).toBeLessThanOrEqual(96);
    expect(JSON.parse(point.blobs[18]).projectionTruncated).toBe(true);
    expect(JSON.parse(point.blobs[19]).subIds).toHaveLength(10);
  },
);

it("#347 stream 判定进 d5 槽：row.streamUnique=1 → doubles[4]=1；旧字段不传 → 0（expand-only）", () => {
  const writeDataPoint = vi.fn();
  writeClickDataPoint({ writeDataPoint } as any, { ...baseRow, streamUnique: 1 });
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.doubles).toEqual([1, 0, 0, 1, 1, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0]); // d8 = CLICK_SCHEMA_VERSION v8
});

it("#65 TTB bridge-time 进 d7 槽：row.bridgeTimeMs=250 → doubles[6]=250；缺省 → 0（TTB_ABSENT）", () => {
  const writeDataPoint = vi.fn();
  writeClickDataPoint({ writeDataPoint } as any, { ...baseRow, bridgeTimeMs: 250 });
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.doubles[6]).toBe(250);
  expect(point.doubles[7]).toBe(8); // schema v8
  const absent = vi.fn();
  writeClickDataPoint({ writeDataPoint: absent } as any, { ...baseRow });
  expect(absent.mock.calls[0][0].doubles[6]).toBe(0); // TTB_ABSENT
});

it("#347 Phase 2 global 判定进 d6 槽：row.globalUnique=1 → doubles[5]=1；缺省 → 0（不伪造判新）", () => {
  const writeDataPoint = vi.fn();
  writeClickDataPoint({ writeDataPoint } as any, { ...baseRow, globalUnique: 1 });
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.doubles).toEqual([1, 0, 0, 1, 0, 1, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0]); // d6=globalUnique（schema v8）
  const repeat = vi.fn();
  writeClickDataPoint({ writeDataPoint: repeat } as any, { ...baseRow, globalUnique: 0 });
  expect(repeat.mock.calls[0][0].doubles[5]).toBe(0);
});

it("v7 增量 double 槽：httpStatus/botScore/outboundActionCode 落入 d11-d13 并可经 mapClickRows 还原", () => {
  const writeDataPoint = vi.fn();
  writeClickDataPoint({ writeDataPoint } as any, {
    ...baseRow,
    httpStatus: 302,
    botScore: 15,
    outboundAction: "redirect",
  });
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.doubles.slice(10, 13)).toEqual([302, 15, 1]);
  const [read] = mapClickRows([
    {
      requestContext: point.blobs[18],
      context: point.blobs[19],
      httpStatus: point.doubles[10],
      botScore: point.doubles[11],
      outboundActionCode: point.doubles[12],
    },
  ]);
  expect(read.httpStatus).toBe(302);
  expect(read.botScore).toBe(15);
  expect(read.outboundAction).toBe("redirect");
});

it("#1187 v8 分段耗时进 d14–d16：给定计时上下文 → 逐位落盘；缺失 → 0（未采集）且不抛错", () => {
  const writeDataPoint = vi.fn();
  writeClickDataPoint({ writeDataPoint } as any, { ...baseRow, configMs: 12, uniqueMs: 7, capacityMs: 3 });
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.doubles.slice(13, 16)).toEqual([12, 7, 3]);
  expect(point.doubles[7]).toBe(8); // schema v8
  // 缺失 = 未采集：写 0，不抛错（blocked / parent / 无判重 / inline uncapped offer 等路径）。
  const absent = vi.fn();
  expect(() => writeClickDataPoint({ writeDataPoint: absent } as any, { ...baseRow })).not.toThrow();
  expect(absent.mock.calls[0][0].doubles.slice(13, 16)).toEqual([0, 0, 0]);
});

it("#1187 分段槽有界：越界截断到 CLICK_PHASE_MS_CAP，负值/NaN/Infinity 归 0（不污染 AE 聚合）", () => {
  const writeDataPoint = vi.fn();
  writeClickDataPoint({ writeDataPoint } as any, {
    ...baseRow,
    configMs: 10 * 60_000,
    uniqueMs: -3,
    capacityMs: Number.NaN,
  });
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.doubles.slice(13, 16)).toEqual([CLICK_PHASE_MS_CAP, 0, 0]);
  const infinite = vi.fn();
  writeClickDataPoint({ writeDataPoint: infinite } as any, { ...baseRow, capacityMs: Number.POSITIVE_INFINITY });
  expect(infinite.mock.calls[0][0].doubles[15]).toBe(0);
});

it("preserves full multibyte IDs and a long legacy Sub ID within the event budget", () => {
  const writeDataPoint = vi.fn();
  const row = { ...baseRow, campaignId: "活动".repeat(16), sourceId: "来源".repeat(80), subId: "旧子渠道".repeat(300) };
  writeClickDataPoint({ writeDataPoint } as any, row);
  const point = writeDataPoint.mock.calls[0][0];
  expect(point.indexes).toEqual([row.campaignId]);
  expect(point.blobs[4]).toBe(row.sourceId);
  expect(point.blobs[12]).toBe(row.subId);
});

it("truncates oversized non-core blobs without losing core attribution slots or exposing values", () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const writeDataPoint = vi.fn();
    expect(() =>
      writeClickDataPoint({ writeDataPoint } as any, { ...baseRow, subId: "秘密子渠道".repeat(2000) }),
    ).not.toThrow();
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
    const point = writeDataPoint.mock.calls[0][0];
    expect(point.blobs.slice(0, 5)).toEqual([
      baseRow.clickId,
      baseRow.offerId,
      baseRow.flowId,
      baseRow.landingId,
      baseRow.sourceId,
    ]);
    expect(point.blobs[11]).toBe(baseRow.ts);
    expect(point.blobs[12]).toBe("");
    expect(point.blobs.reduce((sum: number, value: string) => sum + utf8Length(value), 0)).toBeLessThanOrEqual(
      CLICK_BLOB_SOFT_LIMIT,
    );
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "click_ae_projection_truncated",
        reason: "blob_budget",
        truncatedFields: expect.arrayContaining(["subId"]),
      }),
    );
    expect(JSON.stringify(warning.mock.calls)).not.toContain("秘密");
  } finally {
    warning.mockRestore();
  }
});

it.each([
  { override: { campaignId: "秘密活动".repeat(9) }, reason: "index_budget" },
  { override: { clickId: "秘密点击".repeat(2000) }, reason: "blob_budget" },
])("skips an oversized core $reason event without throwing or exposing values", ({ override, reason }) => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    const writeDataPoint = vi.fn();
    expect(() => writeClickDataPoint({ writeDataPoint } as any, { ...baseRow, ...override })).not.toThrow();
    expect(writeDataPoint).not.toHaveBeenCalled();
    expect(warning).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "click_ae_projection_skipped",
        reason,
        blobBytes: expect.any(Number),
        indexBytes: expect.any(Number),
      }),
    );
    expect(JSON.stringify(warning.mock.calls)).not.toContain("秘密");
  } finally {
    warning.mockRestore();
  }
});

it("never infers ordinal Sub ID 1 from legacy flattened values or materializes oversized prefixes", () => {
  const writeDataPoint = vi.fn();
  const legacy = {
    campaignId: "1",
    clickId: "id",
    offerId: "2",
    flowId: "",
    landingId: "",
    sourceId: "",
    subId: "legacy-from-sub2",
    country: "US",
    device: "desktop",
    os: "linux",
    browser: "chrome",
    isBot: "0",
    referrer: "",
    ts: "2026-11-11T00:00:00Z",
    isUnique: 1,
    cost: 0,
    revenue: 0,
  };
  writeClickDataPoint({ writeDataPoint } as any, legacy);
  const old = writeDataPoint.mock.calls[0][0];
  expect(old.blobs[12]).toBe("legacy-from-sub2");
  expect(old.blobs[13]).toBe("");
  expect(JSON.parse(old.blobs[19])).toMatchObject({
    subIds: Array(10).fill(null),
    subIdStates: Array(10).fill("not_collected"),
  });
  const prefix = "a".repeat(256);
  writeClickDataPoint({ writeDataPoint } as any, { ...legacy, subIds: [prefix + "different"] });
  const oversized = writeDataPoint.mock.calls[1][0];
  expect(oversized.blobs[13]).toBe("");
  expect(oversized.blobs[13]).not.toBe(prefix);
  expect(JSON.parse(oversized.blobs[19])).toMatchObject({ oversizeFields: ["subId1"] });
  expect(JSON.parse(oversized.blobs[19]).subIdStates[0]).toBe("not_projected");
});
