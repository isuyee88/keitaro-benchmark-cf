import { describe, expect, it } from "vitest";

import { DIMS } from "./report";
import {
  appendReportFilterParams,
  createReportQueryParams,
  parseCreateReportQuery,
  parseTrendsQuery,
  reportFiltersFromParams,
  trendsQueryParams,
} from "./report-url-state";

describe("report filter params", () => {
  it("round-trips report filters through filter_<dim> keys", () => {
    const params = new URLSearchParams();
    appendReportFilterParams(params, { browser: "Safari", country: "US" });
    expect(params.get("filter_browser")).toBe("Safari");
    expect(params.get("filter_country")).toBe("US");
    expect(reportFiltersFromParams(params)).toEqual({ browser: "Safari", country: "US" });
  });

  it("ignores unknown dimensions and empty values when parsing", () => {
    const params = new URLSearchParams("filter_notADim=x&filter_browser=&filter_os=iOS");
    expect(reportFiltersFromParams(params)).toEqual({ os: "iOS" });
  });

  it("drops filters that are no longer known dims when serializing", () => {
    const params = new URLSearchParams();
    appendReportFilterParams(params, { browser: "Safari", bogus: "x" } as never);
    expect([...params.keys()].filter((k) => k.startsWith("filter_"))).toEqual(["filter_browser"]);
  });

  it("keeps unrelated bookmark keys untouched", () => {
    const params = new URLSearchParams("keep=bookmark&filter_browser=old");
    const next = trendsQueryParams(params, { segmentKey: "hours", filters: { os: "iOS" } });
    expect(next.get("keep")).toBe("bookmark");
    expect(next.get("filter_os")).toBe("iOS");
    expect(next.get("filter_browser")).toBeNull();
  });
});

describe("trends query state", () => {
  it("serializes segment and filters, omitting defaults", () => {
    const next = trendsQueryParams(new URLSearchParams(), { segmentKey: "days", filters: {} });
    expect([...next.keys()]).toEqual([]);
    const withState = trendsQueryParams(new URLSearchParams("x=1"), {
      segmentKey: "weekdays",
      filters: { sourceId: "fb" },
    });
    expect(withState.get("segment")).toBe("weekdays");
    expect(withState.get("filter_sourceId")).toBe("fb");
    expect(withState.get("x")).toBe("1");
  });

  it("parses segment with invalid fallback and filters", () => {
    expect(parseTrendsQuery(new URLSearchParams("segment=bogus"))).toEqual({ segmentKey: "days", filters: {} });
    expect(parseTrendsQuery(new URLSearchParams("segment=hours&filter_browser=Safari"))).toEqual({
      segmentKey: "hours",
      filters: { browser: "Safari" },
    });
  });

  it("round-trips dateValue-like owned keys only via segment/filters", () => {
    // date 键由页面自己管理；本模块只负责 segment/filters 两个缺口。
    const next = trendsQueryParams(new URLSearchParams("segment=months"), { segmentKey: "months", filters: {} });
    expect(next.toString()).toBe("segment=months");
  });
});

describe("create report applied state", () => {
  it("round-trips dims and filters", () => {
    const applied = { dims: ["offerId", "country"] as Array<(typeof DIMS)[number]>, filters: { os: "iOS" } };
    const params = createReportQueryParams(new URLSearchParams("keep=1"), applied);
    expect(params.get("dims")).toBe("offerId,country");
    expect(params.get("filter_os")).toBe("iOS");
    expect(params.get("keep")).toBe("1");
    expect(parseCreateReportQuery(params)).toEqual({ dims: ["offerId", "country"], filters: { os: "iOS" } });
  });

  it("rejects unknown dims, duplicates and over-length groups", () => {
    expect(parseCreateReportQuery(new URLSearchParams("dims=bogus,offerId,offerId,country,os,browser,device"))).toEqual(
      { dims: ["offerId", "country", "os", "browser", "device"], filters: {} },
    );
  });

  it("returns null state without dims", () => {
    expect(parseCreateReportQuery(new URLSearchParams("filter_os=iOS"))).toBeNull();
  });
});

describe("qa-batch1 F4: special character round-trip", () => {
  it("round-trips filter values with URL-significant characters", () => {
    // 编码只走 URLSearchParams：/ & = 空格与多字节字符必须无损往返（F4 补审缺口）。
    for (const value of ["Chrome/120", "a&b", "x=y", "中文 空格", "100%"]) {
      const params = trendsQueryParams(new URLSearchParams(), { segmentKey: "days", filters: { subId: value } });
      expect(parseTrendsQuery(params)).toEqual({ segmentKey: "days", filters: { subId: value } });
    }
  });
});
