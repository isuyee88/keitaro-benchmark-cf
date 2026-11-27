import { describe, expect, it, vi } from "vitest";
import { rangeBounds } from "../components/DateRange";
import {
  parseClickCursor,
  parseConversionCursor,
  logRangeBounds,
  readLogLocation,
  readLogPageState,
  readLogQuery,
  writeLogLocation,
  writeLogPageState,
  writeLogQuery,
  readLogSnapshot,
} from "./log-query";
vi.mock("../components/icons", () => ({ Icon: () => null }));

const now = Date.parse("2026-11-10T20:30:51.310Z");

describe("exact log windows", () => {
  it("uses precise rolling bounds while retaining aggregate cache buckets", () => {
    expect(logRangeBounds({ kind: "preset", key: "3d" }, now)).toEqual({
      since: "2026-11-07T20:30:51.310Z",
      until: "2026-11-10T20:30:51.310Z",
    });
    expect(rangeBounds({ kind: "preset", key: "3d" }, now)).toEqual({
      since: "2026-11-07T20:30:00.000Z",
      until: "2026-11-10T20:30:00.000Z",
    });
  });
  it.each(["24h", "this_week", "this_month"] as const)("%s includes the current second", (key) => {
    expect(logRangeBounds({ kind: "preset", key }, now).until).toBe("2026-11-10T20:30:51.310Z");
  });
  it.each(["yesterday", "last_month"] as const)("%s preserves its calendar boundary", (key) => {
    expect(logRangeBounds({ kind: "preset", key }, now)).toEqual(rangeBounds({ kind: "preset", key }, now));
  });
  it("keeps midnight queries nonempty without inventing a five minute extension", () => {
    expect(logRangeBounds({ kind: "preset", key: "24h" }, Date.parse("2026-11-10T16:00:00Z"))).toEqual({
      since: "2026-11-10T16:00:00.000Z",
      until: "2026-11-10T16:00:00.001Z",
    });
  });
});

describe("log query URLs", () => {
  it("preserves a valid observation instant and rejects invalid or future snapshots", () => {
    expect(readLogSnapshot(new URLSearchParams({ snapshot: "2026-11-10T20:30:51.310Z" }), now)).toBe(now);
    for (const snapshot of ["bad", "2026-02-30T00:00:00Z", "2026-11-10T20:40:00Z", "2026-11-10"]) {
      expect(readLogSnapshot(new URLSearchParams({ snapshot }), now)).toBeUndefined();
    }
    expect(readLogSnapshot(new URLSearchParams(), now)).toBeUndefined();
  });
  it("drops old page and snapshot state when query membership changes", () => {
    const next = writeLogQuery(
      new URLSearchParams("snapshot=old&context_snapshot=old&page=2&cursors=old&sort=cost&cols=clickId"),
      {
        dateRange: { kind: "preset", key: "3d" },
        filters: [],
        pageSize: 100,
      },
    );
    expect(next.has("page")).toBe(false);
    expect(next.has("cursors")).toBe(false);
    expect(next.has("snapshot")).toBe(false);
    expect(next.has("context_snapshot")).toBe(false);
    expect(next.get("sort")).toBe("cost");
    expect(next.get("cols")).toBe("clickId");
  });
  it("round-trips the last supported page and never writes an unsupported page", () => {
    const last = writeLogPageState(new URLSearchParams(), { page: 1000, cursors: Array(1001).fill(undefined) });
    expect(readLogPageState(last, parseClickCursor, true).page).toBe(1000);
    const overflow = writeLogPageState(last, { page: 1001, cursors: Array(1002).fill(undefined) });
    expect(overflow.has("page")).toBe(false);
    expect(overflow.has("cursors")).toBe(false);
  });
  it("round-trips the largest valid cursor chain without including it in the request query", () => {
    // Each non-ASCII character occupies three UTF-8 bytes and nine URL characters.
    const cursor = { before: "2026-11-10T20:30:51.123456789+00:00", beforeId: "界".repeat(128) };
    const cursors = [undefined, ...Array<typeof cursor>(1000).fill(cursor)];
    const loc = writeLogLocation(writeLogPageState(new URLSearchParams(), { page: 1000, cursors }));
    expect(loc.search).toBe("?page=1000");
    expect(readLogPageState(readLogLocation(loc.search, loc.hash), parseClickCursor)).toEqual({ page: 1000, cursors });
    expect(readLogPageState(readLogLocation(loc.search, loc.hash + "a".repeat(1_400_000)), parseClickCursor).page).toBe(
      0,
    );
  });
  it("requires bounded complete cursor identities and valid UTC timestamps", () => {
    for (const before of ["0", "2026-02-30T00:00:00Z", "2026-11-10"]) {
      expect(parseClickCursor({ before, beforeId: "c1" })).toBeUndefined();
      expect(parseConversionCursor({ before, beforeId: 1 })).toBeUndefined();
    }
    expect(parseClickCursor({ before: "2026-11-10 10:00:00", beforeId: "c1" })).toBeDefined();
    expect(parseClickCursor({ before: "2026-11-10T10:00:00Z", beforeId: "x".repeat(129) })).toBeUndefined();
  });
  it("round-trips cursor page state for reload and rejects malformed cursor history", () => {
    const cursor = { before: "2026-11-03T09:00:00Z", beforeId: "c35" };
    const params = writeLogPageState(new URLSearchParams("range=24h"), { page: 1, cursors: [undefined, cursor] });
    expect(params.get("page")).toBe("1");
    expect(readLogPageState(params, parseClickCursor)).toEqual({ page: 1, cursors: [undefined, cursor] });
    expect(
      readLogPageState(new URLSearchParams("page=2&cursors=%5Bnull%2C%7B%7D%2Cnull%5D"), parseClickCursor),
    ).toEqual({
      page: 0,
      cursors: [undefined],
    });
    expect(
      readLogPageState(
        new URLSearchParams("page=1&cursors=%5Bnull%2C%7B%22before%22%3A%22bad%22%7D%5D"),
        parseClickCursor,
      ),
    ).toEqual({ page: 0, cursors: [undefined] });
    expect(parseClickCursor({ before: "2026-11-03T09:00:00Z", beforeId: "" })).toBeUndefined();
    expect(parseClickCursor({ before: "2026-11-03T09:00:00Z" })).toBeUndefined();
    expect(parseConversionCursor({ before: "2026-11-03T09:00:00Z" })).toBeUndefined();
    const missingClickId = new URLSearchParams({
      page: "1",
      cursors: JSON.stringify([null, { before: "2026-11-03T09:00:00Z" }]),
    });
    expect(readLogPageState(missingClickId, parseClickCursor, true)).toEqual({ page: 0, cursors: [undefined] });
    expect(readLogPageState(new URLSearchParams("page=1&cursors=%5Bnull%2Cnull%5D"), parseClickCursor, true)).toEqual({
      page: 1,
      cursors: [undefined, undefined],
    });
    expect(parseConversionCursor({ before: "2026-11-03T09:00:00Z", beforeId: 42 })).toBeDefined();
    expect(parseConversionCursor({ before: "2026-11-03T09:00:00Z", beforeId: "42" })).toBeUndefined();
    expect(
      parseConversionCursor({ before: "2026-11-03T09:00:00Z", beforeId: 42, contextSnapshotIso: "bad" }),
    ).toBeUndefined();
    expect(
      parseConversionCursor({
        before: "2026-11-03T09:00:00Z",
        beforeId: 42,
        contextSnapshotIso: new Date(Date.now() + 301_000).toISOString(),
      }),
    ).toBeUndefined();
    expect(
      parseConversionCursor({
        before: "2026-11-03T09:00:00Z",
        beforeId: 42,
        contextSnapshotIso: "2026-11-03T09:00:00.000Z",
      }),
    ).toBeDefined();
  });
  it("round-trips date, filter values and page size without dropping other query parameters", () => {
    const value = {
      dateRange: {
        kind: "custom" as const,
        range: { sinceIso: "2026-11-10T16:00:00.000Z", untilIso: "2026-11-10T20:00:00.000Z" },
      },
      filters: [{ field: "country", operator: "EQUALS" as const, values: ["US"] }],
      pageSize: 100,
    };
    const params = writeLogQuery(new URLSearchParams("other=kept&range=3d"), value);
    expect(params.get("other")).toBe("kept");
    expect(params.has("range")).toBe(false);
    expect(readLogQuery(params, "clicks")).toEqual(value);
  });
  it.each([
    "range=unknown",
    "size=999",
    "since=bad&until=bad",
    "since=2026-11-11&until=2026-11-10",
    "since=2026-11-10",
    "filters=broken",
    'filters=[{"field":"unknown","operator":"EQUALS","values":["x"]}]',
  ])("fails closed for malformed query %s", (query) => {
    expect(readLogQuery(new URLSearchParams(query), "clicks").error).toBeTruthy();
  });
  it("applies the conversion field whitelist rather than accepting arbitrary fields", () => {
    const params = new URLSearchParams({
      filters: JSON.stringify([{ field: "unsupportedFutureField", operator: "EQUALS", values: ["US"] }]),
    });
    expect(readLogQuery(params, "conversions").error).toBeTruthy();
  });
  it("clearing query parameters restores defaults", () => {
    expect(readLogQuery(new URLSearchParams(), "clicks")).toEqual({
      dateRange: { kind: "preset", key: "24h" },
      filters: [],
      pageSize: 25,
    });
  });
  it("uses a seven-day default only for conversion logs", () => {
    expect(readLogQuery(new URLSearchParams(), "conversions")).toEqual({
      dateRange: { kind: "preset", key: "7d" },
      filters: [],
      pageSize: 25,
    });
    expect(readLogQuery(new URLSearchParams("range=3d"), "conversions").dateRange).toEqual({
      kind: "preset",
      key: "3d",
    });
  });
});
