import { describe, expect, it } from "vitest";

import {
  DEFAULT_CAMPAIGN_LIST_STATE,
  fromRowPage,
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
});
