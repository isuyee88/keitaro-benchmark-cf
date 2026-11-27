import { describe, expect, it, vi } from "vitest";
import { rangeBounds } from "../components/DateRange";
import {
  isClickCursor,
  isConversionCursor,
  logRangeBounds,
  readLogPageState,
  readLogQuery,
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
    const next = writeLogQuery(new URLSearchParams("snapshot=old&page=2&cursors=old&sort=cost&cols=clickId"), {
      dateRange: { kind: "preset", key: "3d" },
      filters: [],
      pageSize: 100,
    });
    expect(next.has("page")).toBe(false);
    expect(next.has("cursors")).toBe(false);
    expect(next.has("snapshot")).toBe(false);
    expect(next.get("sort")).toBe("cost");
    expect(next.get("cols")).toBe("clickId");
  });
  it("round-trips the last supported page and never writes an unsupported page", () => {
    const last = writeLogPageState(new URLSearchParams(), { page: 1000, cursors: Array(1001).fill(undefined) });
    expect(readLogPageState(last, isClickCursor, true).page).toBe(1000);
    const overflow = writeLogPageState(last, { page: 1001, cursors: Array(1002).fill(undefined) });
    expect(overflow.has("page")).toBe(false);
    expect(overflow.has("cursors")).toBe(false);
  });
  it("requires bounded complete cursor identities and valid UTC timestamps", () => {
    for (const before of ["0", "2026-02-30T00:00:00Z", "2026-11-10"]) {
      expect(isClickCursor({ before, beforeId: "c1" })).toBe(false);
      expect(isConversionCursor({ before, beforeId: 1 })).toBe(false);
    }
    expect(isClickCursor({ before: "2026-11-10 10:00:00", beforeId: "c1" })).toBe(true);
    expect(isClickCursor({ before: "2026-11-10T10:00:00Z", beforeId: "x".repeat(129) })).toBe(false);
  });
  it("round-trips cursor page state for reload and rejects malformed cursor history", () => {
    const cursor = { before: "2026-11-03T09:00:00Z", beforeId: "c35" };
    const hasClickCursorId = (value: unknown): value is typeof cursor =>
      isClickCursor(value) && value.beforeId !== undefined;
    const params = writeLogPageState(new URLSearchParams("range=24h"), { page: 1, cursors: [undefined, cursor] });
    expect(params.get("page")).toBe("1");
    expect(readLogPageState(params, hasClickCursorId)).toEqual({ page: 1, cursors: [undefined, cursor] });
    expect(readLogPageState(new URLSearchParams("page=2&cursors=%5Bnull%2C%7B%7D%2Cnull%5D"), isClickCursor)).toEqual({
      page: 0,
      cursors: [undefined],
    });
    expect(
      readLogPageState(
        new URLSearchParams("page=1&cursors=%5Bnull%2C%7B%22before%22%3A%22bad%22%7D%5D"),
        isClickCursor,
      ),
    ).toEqual({ page: 0, cursors: [undefined] });
    expect(isClickCursor({ before: "2026-11-03T09:00:00Z", beforeId: "" })).toBe(false);
    expect(isClickCursor({ before: "2026-11-03T09:00:00Z" })).toBe(false);
    expect(isConversionCursor({ before: "2026-11-03T09:00:00Z" })).toBe(false);
    const missingClickId = new URLSearchParams({
      page: "1",
      cursors: JSON.stringify([null, { before: "2026-11-03T09:00:00Z" }]),
    });
    expect(readLogPageState(missingClickId, isClickCursor, true)).toEqual({ page: 0, cursors: [undefined] });
    expect(readLogPageState(new URLSearchParams("page=1&cursors=%5Bnull%2Cnull%5D"), isClickCursor, true)).toEqual({
      page: 1,
      cursors: [undefined, undefined],
    });
    expect(isConversionCursor({ before: "2026-11-03T09:00:00Z", beforeId: 42 })).toBe(true);
    expect(isConversionCursor({ before: "2026-11-03T09:00:00Z", beforeId: "42" })).toBe(false);
    expect(isConversionCursor({ before: "2026-11-03T09:00:00Z", beforeId: 42, contextSnapshotIso: "bad" })).toBe(false);
    expect(
      isConversionCursor({
        before: "2026-11-03T09:00:00Z",
        beforeId: 42,
        contextSnapshotIso: new Date(Date.now() + 301_000).toISOString(),
      }),
    ).toBe(false);
    expect(
      isConversionCursor({
        before: "2026-11-03T09:00:00Z",
        beforeId: 42,
        contextSnapshotIso: "2026-11-03T09:00:00.000Z",
      }),
    ).toBe(true);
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
