// maintenance-url.test.ts —— #1547：维护页 Tab / 筛选状态与 URL 往返（刷新 / 分享 / 后退恢复）。
import { describe, expect, it } from "vitest";

import {
  archiveQueryParams,
  geoDbsQueryParams,
  logsQueryParams,
  parseArchiveTab,
  parseGeoDbsTab,
  parseLogsQuery,
  parseS2SQuery,
  s2sQueryParams,
} from "./maintenance-url";

describe("Logs URL state", () => {
  it("defaults to System with empty filters and omits defaults from the URL", () => {
    expect(parseLogsQuery(new URLSearchParams(""))).toEqual({
      tab: "System",
      q: "",
      level: "",
      category: "",
      action: "",
    });
    expect(logsQueryParams(new URLSearchParams(""), parseLogsQuery(new URLSearchParams(""))).toString()).toBe("");
  });

  it("round-trips tab, search, level, category and action", () => {
    const state = {
      tab: "Traffic log" as const,
      q: "click-1",
      level: "error" as const,
      category: "postback",
      action: "inbound_ok",
    };
    const params = logsQueryParams(new URLSearchParams("foo=bar"), state);
    expect(params.get("foo")).toBe("bar");
    expect(params.get("tab")).toBe("traffic");
    expect(parseLogsQuery(params)).toEqual(state);
  });

  it("ignores unknown tab/level/category/action values", () => {
    const parsed = parseLogsQuery(
      new URLSearchParams("tab=bogus&level=critical&category=has%20space&action=drop%20table"),
    );
    expect(parsed).toEqual({ tab: "System", q: "", level: "", category: "", action: "" });
  });

  it("keeps the System level out of other tabs' URL", () => {
    const params = logsQueryParams(new URLSearchParams("level=error&q=old"), {
      tab: "SSL",
      q: "",
      level: "",
      category: "",
      action: "",
    });
    expect(params.toString()).toBe("tab=ssl");
  });
});

describe("Archive / Geo DBs tab URL state", () => {
  it("round-trips archive tabs and falls back for unknown values", () => {
    expect(parseArchiveTab(new URLSearchParams("tab=offers"))).toBe("offers");
    expect(parseArchiveTab(new URLSearchParams("tab=users"))).toBe("users");
    expect(parseArchiveTab(new URLSearchParams("tab=bogus"))).toBe("campaigns");
    expect(archiveQueryParams(new URLSearchParams("foo=1"), "offers").toString()).toBe("foo=1&tab=offers");
    expect(archiveQueryParams(new URLSearchParams("foo=1&tab=offers"), "campaigns").toString()).toBe("foo=1");
  });

  it("round-trips Geo DB tabs", () => {
    expect(parseGeoDbsTab(new URLSearchParams("tab=settings"))).toBe("settings");
    expect(parseGeoDbsTab(new URLSearchParams("tab=databases"))).toBe("databases");
    expect(parseGeoDbsTab(new URLSearchParams("tab=weird"))).toBe("databases");
    expect(geoDbsQueryParams(new URLSearchParams(""), "settings").toString()).toBe("tab=settings");
    expect(geoDbsQueryParams(new URLSearchParams("tab=settings"), "databases").toString()).toBe("");
  });
});

describe("S2S URL state", () => {
  it("defaults to queue with empty filters and omits defaults", () => {
    expect(parseS2SQuery(new URLSearchParams(""))).toEqual({
      view: "queue",
      filter: { since: "", until: "", entity_type: "", entity_id: "", state: "" },
    });
    expect(s2sQueryParams(new URLSearchParams(""), parseS2SQuery(new URLSearchParams(""))).toString()).toBe("");
  });

  it("round-trips view and filters", () => {
    const state = {
      view: "attempts" as const,
      filter: {
        since: "2026-11-01",
        until: "2026-11-13",
        entity_type: "campaign_id",
        entity_id: "camp-1",
        state: "failed",
      },
    };
    const params = s2sQueryParams(new URLSearchParams(""), state);
    expect(params.get("view")).toBe("attempts");
    expect(parseS2SQuery(params)).toEqual(state);
  });

  it("drops states that do not belong to the selected view or invalid dates", () => {
    const queue = parseS2SQuery(new URLSearchParams("view=attempts&state=delivered&since=not-a-date"));
    expect(queue.view).toBe("attempts");
    expect(queue.filter.state).toBe("");
    expect(queue.filter.since).toBe("");
    expect(parseS2SQuery(new URLSearchParams("view=queue&state=succeeded")).filter.state).toBe("");
    expect(parseS2SQuery(new URLSearchParams("view=queue&state=retry_pending")).filter.state).toBe("retry_pending");
    expect(parseS2SQuery(new URLSearchParams("entity_type=offer_id")).filter.entity_type).toBe("");
    expect(parseS2SQuery(new URLSearchParams(`entity_id=${"x".repeat(129)}`)).filter.entity_id).toBe("");
  });
});
