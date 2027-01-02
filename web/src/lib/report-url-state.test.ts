import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { DIMS } from "./report";
import {
  appendLogSortParams,
  appendReportFilterParams,
  appendVisibleColsParams,
  createReportQueryParams,
  parseCreateReportQuery,
  parseLogSortParams,
  parseTrendsQuery,
  parseVisibleColsParam,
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

// #498：维度分组状态入 URL（dim=白名单维度；缺省/非法键回落全局时序，不写 dim 参数）。
describe("#498 trends dimension grouping URL state", () => {
  it("parses a whitelisted dim and ignores unknown or empty values", () => {
    expect(parseTrendsQuery(new URLSearchParams("dim=campaignId")).dim).toBe("campaignId");
    expect(parseTrendsQuery(new URLSearchParams("dim=bogus")).dim).toBeUndefined();
    expect(parseTrendsQuery(new URLSearchParams("dim=")).dim).toBeUndefined();
  });

  it("writes dim only when set and removes stale dim on clear", () => {
    const withDim = trendsQueryParams(new URLSearchParams("keep=1"), {
      segmentKey: "days",
      filters: {},
      dim: "sourceId",
    });
    expect(withDim.get("dim")).toBe("sourceId");
    expect(withDim.get("keep")).toBe("1");
    const cleared = trendsQueryParams(new URLSearchParams("dim=campaignId&keep=1"), {
      segmentKey: "days",
      filters: {},
      dim: null,
    });
    expect(cleared.get("dim")).toBeNull();
    expect(cleared.get("keep")).toBe("1");
  });

  it("round-trips dim together with filters and segment", () => {
    const params = trendsQueryParams(new URLSearchParams(), {
      segmentKey: "days",
      filters: { country: "US" },
      dim: "campaignId",
    });
    expect(params.get("dim")).toBe("campaignId");
    expect(params.get("filter_country")).toBe("US");
    const parsed = parseTrendsQuery(params);
    expect(parsed.dim).toBe("campaignId");
    expect(parsed.filters).toEqual({ country: "US" });
    expect(parsed.segmentKey).toBe("days");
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

  it("#492 parses time grouping dims alongside entity dims and filters", () => {
    const state = parseCreateReportQuery(new URLSearchParams("dims=year,offerId&filter_country=US"));
    expect(state?.dims).toEqual(["year", "offerId"]);
    expect(state?.filters).toEqual({ country: "US" });
    // 未知时间维度名不进入白名单。
    expect(parseCreateReportQuery(new URLSearchParams("dims=fortnight"))).toBeNull();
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

// #141 余项：日志页排序入 URL。键名与服务端排序契约（clicks 路由 sort/order）一致，
// 便于把页面 URL 的排序意图原样透传给 API；白名单外的键忽略，避免陈旧书签触发 400。
describe("#141 log sort URL state", () => {
  const SORTABLE = ["ts", "country", "cost"] as const;

  it("round-trips sort through sort/order keys", () => {
    const params = new URLSearchParams();
    appendLogSortParams(params, { key: "country", dir: "desc" });
    expect(params.get("sort")).toBe("country");
    expect(params.get("order")).toBe("desc");
    expect(parseLogSortParams(params, SORTABLE)).toEqual({ key: "country", dir: "desc" });
  });

  it("omits null sort, clears stale keys and keeps unrelated params", () => {
    const params = new URLSearchParams("sort=country&order=asc&keep=1");
    appendLogSortParams(params, null);
    expect(params.get("sort")).toBeNull();
    expect(params.get("order")).toBeNull();
    expect(params.get("keep")).toBe("1");
    expect(parseLogSortParams(new URLSearchParams(), SORTABLE)).toBeNull();
  });

  it("ignores non-whitelisted keys and invalid directions", () => {
    expect(parseLogSortParams(new URLSearchParams("sort=blob7&order=asc"), SORTABLE)).toBeNull();
    expect(parseLogSortParams(new URLSearchParams("sort=country&order=down"), SORTABLE)).toBeNull();
    // order 缺省 = asc，与 clicks 路由的默认方向约定一致。
    expect(parseLogSortParams(new URLSearchParams("sort=cost"), SORTABLE)).toEqual({ key: "cost", dir: "asc" });
  });
});

describe("#170 visible-columns URL state", () => {
  const KEYS = ["id", "name", "ts", "country", "cost"] as const;
  it("round-trips a whitelisted cols list and ignores unknown tokens", () => {
    const params = new URLSearchParams();
    appendVisibleColsParams(params, ["id", "ts"]);
    expect(parseVisibleColsParam(params, KEYS)).toEqual(["id", "ts"]);
  });
  it("drops stale/unknown keys and de-duplicates", () => {
    const params = new URLSearchParams("cols=ts,bogus,ts,id");
    expect(parseVisibleColsParam(params, KEYS)).toEqual(["ts", "id"]);
  });
  it("clears the cols key when null/empty", () => {
    const params = new URLSearchParams("cols=id,ts&keep=1");
    appendVisibleColsParams(params, null);
    expect(params.has("cols")).toBe(false);
    expect(params.get("keep")).toBe("1");
  });
  it("returns null when cols is absent", () => {
    expect(parseVisibleColsParam(new URLSearchParams("x=1"), KEYS)).toBeNull();
  });
  it("derives log page visible columns directly from URL with flushSync navigation", () => {
    for (const page of ["ConversionLog.tsx", "ClickLog.tsx"]) {
      const source = readFileSync(resolve(process.cwd(), "web/src/pages", page), "utf8");
      expect(source).not.toContain("setColumnState");
      expect(source).toMatch(/onColsChange[\s\S]*?flushSync:\s*true/);
    }
  });
});
