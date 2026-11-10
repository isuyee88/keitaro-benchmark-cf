import { describe, expect, it, vi } from "vitest";
import { rangeBounds } from "../components/DateRange";
import { logRangeBounds, readLogQuery, writeLogQuery } from "./log-query";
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
});
