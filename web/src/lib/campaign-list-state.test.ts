import { describe, expect, it } from "vitest";

import {
  clearCampaignListFilters,
  DEFAULT_CAMPAIGN_LIST_STATE,
  fromRowPage,
  hasActiveCampaignListFilters,
  parseCampaignListState,
  toRowPage,
  writeCampaignListState,
  type CampaignListState,
} from "./campaign-list-state";

const sorts = new Set(["created_at", "id", "name", "cost"]);
const sizes = [25, 50, 100, 250, 500, 1000];
const states = ["active", "inactive"];
const parse = (query: string) => parseCampaignListState(new URLSearchParams(query), { sorts, sizes, states });

describe("parseCampaignListState", () => {
  it("returns defaults for an empty query", () => {
    expect(parse("")).toEqual(DEFAULT_CAMPAIGN_LIST_STATE);
  });

  it("parses valid filters, pagination, sort and range", () => {
    expect(parse("q=alpha&state=active&group=G1&source=22&page=2&size=100&sort=name&order=asc&range=7d")).toEqual({
      q: "alpha",
      state: "active",
      group: "G1",
      source: "22",
      page: 2,
      size: 100,
      sort: "name",
      order: "asc",
      range: "7d",
      since: "",
      until: "",
      network: "",
      dns: "",
    });
  });

  it("falls back on invalid values instead of throwing", () => {
    const state = parse("page=-1&size=999&sort=clicks&order=sideways&range=forever&state=paused");
    expect(state.page).toBe(0);
    expect(state.size).toBe(25);
    expect(state.sort).toBe("created_at");
    expect(state.order).toBe("desc");
    expect(state.range).toBe("24h");
    expect(state.state).toBe("");
  });

  it("parses network and dns filters and writes them back", () => {
    const state = parse("network=9&dns=cloudflare");
    expect(state.network).toBe("9");
    expect(state.dns).toBe("cloudflare");
    const out = writeCampaignListState(new URLSearchParams(), {
      ...DEFAULT_CAMPAIGN_LIST_STATE,
      network: "9",
      dns: "cloudflare",
    });
    expect(out.get("network")).toBe("9");
    expect(out.get("dns")).toBe("cloudflare");
  });

  it("#539 clamps a URL page so offset = page * size never exceeds the server budget", () => {
    // offset ≤ 100000：size=25 → 最大合法 0-based page 4000（offset 100000）。
    expect(parse("page=4000&size=25").page).toBe(4000);
    expect(parse("page=4001&size=25").page).toBe(4000);
    expect(parse("page=99999999&size=25").page).toBe(4000);
    // size=1000 → 最大合法 0-based page 100。
    expect(parse("page=100&size=1000").page).toBe(100);
    expect(parse("page=101&size=1000").page).toBe(100);
    // 非整数/负数仍按既有规则回退 0（预算逻辑只约束合法整数）。
    expect(parse("page=2.5&size=25").page).toBe(0);
    expect(parse("page=-3&size=25").page).toBe(0);
  });

  it("#539 clamps by the actual implicit default size (Offers/Landings 250), not the fallback 25", () => {
    // #539 评审：缺 size 时 Offers/Landings 实际请求 size=250，parser 预算 clamp 必须与真实 size 同源。
    // size=250 → 最大合法 0-based page 400（offset 100000）；?page=401 不得按 25 放行到 offset 100250。
    const parse250 = (query: string) =>
      parseCampaignListState(new URLSearchParams(query), { sorts, sizes, states, defaultPageSize: 250 });
    expect(parse250("page=401").size).toBe(250);
    expect(parse250("page=401").page).toBe(400);
    expect(parse250("page=400").page).toBe(400);
    expect(parse250("page=99999999").page).toBe(400);
    expect(parse250("page=2.5").page).toBe(0);
  });

  it("#539 explicit size still wins as the clamp basis", () => {
    const parse250 = (query: string) =>
      parseCampaignListState(new URLSearchParams(query), { sorts, sizes, states, defaultPageSize: 250 });
    expect(parse250("page=401&size=25").size).toBe(25);
    expect(parse250("page=401&size=25").page).toBe(401);
    expect(parse250("page=4000&size=25").page).toBe(4000);
    expect(parse250("page=400&size=250").page).toBe(400);
    expect(parse250("page=401&size=250").page).toBe(400);
  });

  it("#539 default 25 behaviour is unchanged when no default size is given", () => {
    expect(parse("page=401").size).toBe(25);
    expect(parse("page=401").page).toBe(401);
    expect(parse("page=4000").page).toBe(4000);
  });

  it("keeps a valid custom range pair and drops a partial/invalid pair", () => {
    const ok = parse("since=2026-11-02&until=2026-11-05");
    expect(ok.since).toBe("2026-11-02");
    expect(ok.until).toBe("2026-11-05");

    const partial = parse("since=2026-11-02");
    expect(partial.since).toBe("");
    expect(partial.until).toBe("");

    const invalid = parse("since=invalid&until=2026-11-05");
    expect(invalid.since).toBe("");
    expect(invalid.until).toBe("");
  });
});

describe("writeCampaignListState", () => {
  it("writes only non-default values and preserves unrelated params", () => {
    const state: CampaignListState = {
      ...DEFAULT_CAMPAIGN_LIST_STATE,
      q: "alpha",
      state: "inactive",
      page: 1,
      size: 250,
      sort: "cost",
      order: "asc",
      range: "30d",
    };
    const out = writeCampaignListState(new URLSearchParams("keep=1"), state);
    expect(out.get("keep")).toBe("1");
    expect(out.get("q")).toBe("alpha");
    expect(out.get("state")).toBe("inactive");
    expect(out.get("page")).toBe("1");
    expect(out.get("size")).toBe("250");
    expect(out.get("sort")).toBe("cost");
    expect(out.get("order")).toBe("asc");
    expect(out.get("range")).toBe("30d");
    expect(out.get("group")).toBeNull();
    expect(out.get("source")).toBeNull();
  });

  it("removes stale values when state returns to defaults", () => {
    const out = writeCampaignListState(
      new URLSearchParams("q=old&page=3&size=500&sort=id&order=asc&range=7d&since=2026-11-02&until=2026-11-05"),
      { ...DEFAULT_CAMPAIGN_LIST_STATE },
    );
    for (const key of ["q", "page", "size", "sort", "order", "range", "since", "until"]) {
      expect(out.get(key)).toBeNull();
    }
  });

  it("round-trips a non-default state", () => {
    const state: CampaignListState = {
      q: "beta",
      state: "active",
      group: "Group A",
      source: "7",
      page: 4,
      size: 1000,
      sort: "id",
      order: "asc",
      range: "24h",
      since: "",
      until: "",
      network: "",
      dns: "",
    };
    expect(parse(writeCampaignListState(new URLSearchParams(), state).toString())).toEqual(state);
  });

  it("omits an entity-specific default page size but keeps explicit ones", () => {
    const atDefault = writeCampaignListState(
      new URLSearchParams(),
      { ...DEFAULT_CAMPAIGN_LIST_STATE, size: 250 },
      { defaultSize: 250 },
    );
    expect(atDefault.get("size")).toBeNull();

    const explicit = writeCampaignListState(
      new URLSearchParams(),
      { ...DEFAULT_CAMPAIGN_LIST_STATE, size: 100 },
      { defaultSize: 250 },
    );
    expect(explicit.get("size")).toBe("100");
  });
});

describe("row page conversion", () => {
  it("maps 0-based URL pages to 1-based DataTable pages", () => {
    expect(toRowPage(0)).toBe(1);
    expect(toRowPage(3)).toBe(4);
  });

  it("never returns a negative URL page from the table", () => {
    expect(fromRowPage(1)).toBe(0);
    expect(fromRowPage(0)).toBe(0);
    expect(fromRowPage(-5)).toBe(0);
  });

  it("round-trips landing filter for Landings -> Offers navigation (#537)", () => {
    const parsed = parse("landing=42");
    expect(parsed.landing).toBe("42");
    const serialized = writeCampaignListState(new URLSearchParams(), parsed);
    expect(serialized.get("landing")).toBe("42");
    const cleared = writeCampaignListState(serialized, { ...parsed, landing: "" });
    expect(cleared.get("landing")).toBeNull();
  });

  it("#1148 round-trips the Flows Favourite filter so a reload keeps the starred-only list", () => {
    const parsed = parse("favourite=1");
    expect(parsed.favourite).toBe("1");
    const serialized = writeCampaignListState(new URLSearchParams("keep=1"), { ...parsed, q: "Flow" });
    // 收藏过滤与其它托管参数互不覆盖：同一次写入里 q 与 favourite 都在。
    expect(serialized.get("q")).toBe("Flow");
    expect(serialized.get("favourite")).toBe("1");
    expect(serialized.get("keep")).toBe("1");
    expect(parse(serialized.toString()).favourite).toBe("1");

    // 取消收藏过滤后不得残留 favourite（URL 即状态真源，刷新不能复活过滤）。
    const cleared = writeCampaignListState(serialized, { ...parsed, q: "Flow", favourite: undefined });
    expect(cleared.get("favourite")).toBeNull();
    expect(cleared.get("q")).toBe("Flow");
  });

  it("#1148 ignores a non-canonical favourite value instead of filtering on it", () => {
    expect(parse("favourite=0").favourite).toBeUndefined();
    expect(parse("favourite=true").favourite).toBeUndefined();
    expect(parse("favourite=").favourite).toBeUndefined();
  });
});

describe("#1539 URL filter helpers", () => {
  it("detects whether any user-visible filter is active (sort/page/size/range are not filters)", () => {
    const defaults = { ...DEFAULT_CAMPAIGN_LIST_STATE, page: 3, size: 100, sort: "id", order: "asc" as const };
    expect(hasActiveCampaignListFilters(defaults)).toBe(false);
    for (const patch of [
      { q: "alpha" },
      { state: "active" },
      { group: "Group A" },
      { source: "7" },
      { network: "n1" },
      { dns: "cloudflare" },
      { clicks: "1" },
      { landing: "42" },
      { favourite: "1" },
    ]) {
      expect(hasActiveCampaignListFilters({ ...defaults, ...patch })).toBe(true);
    }
  });

  it("clears only filters (keeps sort, page size and date range) and resets the page", () => {
    const state: CampaignListState = {
      ...DEFAULT_CAMPAIGN_LIST_STATE,
      q: "alpha",
      state: "active",
      group: "Group A",
      source: "7",
      network: "n1",
      dns: "cloudflare",
      clicks: "1",
      landing: "42",
      favourite: "1",
      page: 3,
      size: 100,
      sort: "id",
      order: "asc",
      range: "7d",
      since: "",
      until: "",
    };
    const cleared = clearCampaignListFilters(state);
    expect(cleared.q).toBe("");
    expect(cleared.state).toBe("");
    expect(cleared.group).toBe("");
    expect(cleared.source).toBe("");
    expect(cleared.network).toBe("");
    expect(cleared.dns).toBe("");
    expect(cleared.clicks).toBeUndefined();
    expect(cleared.landing).toBeUndefined();
    expect(cleared.favourite).toBeUndefined();
    expect(cleared.page).toBe(0);
    expect(cleared.size).toBe(100);
    expect(cleared.sort).toBe("id");
    expect(cleared.order).toBe("asc");
    expect(cleared.range).toBe("7d");
    expect(hasActiveCampaignListFilters(cleared)).toBe(false);
  });

  it("keeps a dns deep-link through the canonical parse -> write round trip (#1539 no silent drop)", () => {
    const params = new URLSearchParams("dns=cloudflare&q=Alpha&page=2&sort=id&order=asc");
    const parsed = parseCampaignListState(params, { sorts, sizes, states });
    const canonical = writeCampaignListState(params, parsed);
    expect(canonical.get("dns")).toBe("cloudflare");
    expect(canonical.get("q")).toBe("Alpha");
    expect(canonical.get("page")).toBe("2");
    expect(canonical.get("sort")).toBe("id");
    expect(canonical.get("order")).toBe("asc");

    const cleared = writeCampaignListState(canonical, clearCampaignListFilters(parsed));
    expect(cleared.get("dns")).toBeNull();
  });
});
