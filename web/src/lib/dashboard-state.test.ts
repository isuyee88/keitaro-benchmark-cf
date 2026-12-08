import { describe, expect, it } from "vitest";
import {
  DASHBOARD_PREFS_KEY,
  dashboardPanelMetricValue,
  dashboardQueryParams,
  defaultDashboardPreferences,
  parseDashboardPreferences,
  parseDashboardQuery,
  serializeDashboardPreferences,
} from "./dashboard-state";

describe("Dashboard panel metric capabilities", () => {
  const row = { clicks: 12, uniques: 10, conversions: 0 };

  it.each(["subId", "region", "city", "connection"] as const)(
    "shows unavailable %s conversion metrics as unknown rather than zero",
    (dimension) => {
      expect(dashboardPanelMetricValue(dimension, "conversions", row)).toBe("—");
      expect(dashboardPanelMetricValue(dimension, "clicks", row)).toBe(12);
      expect(dashboardPanelMetricValue(dimension, "uniques", row)).toBe(10);
    },
  );

  it.each(["campaignId", "landingId", "offerId", "sourceId", "country", "device", "os", "browser"] as const)(
    "retains known zero conversions for %s",
    (dimension) => {
      expect(dashboardPanelMetricValue(dimension, "conversions", row)).toBe(0);
      expect(dashboardPanelMetricValue(dimension, "conversions", { ...row, conversions: 2 })).toBe(2);
    },
  );
});

describe("Dashboard URL query state", () => {
  it("restores the selected campaign and custom comparison factor", () => {
    expect(parseDashboardQuery(new URLSearchParams("campaign=22&range=7d&compare=custom&compareFactor=7"))).toEqual({
      campaignId: "22",
      dateValue: { kind: "preset", key: "7d" },
      compare: "custom",
      compareFactor: 7,
    });
  });

  it("restores exact custom instants instead of rounding them to days", () => {
    const state = parseDashboardQuery(
      new URLSearchParams("since=2026-11-11T01:15:00.000Z&until=2026-11-12T02:45:00.000Z&range=7d"),
    );
    expect(state.dateValue).toEqual({
      kind: "custom",
      range: { sinceIso: "2026-11-11T01:15:00.000Z", untilIso: "2026-11-12T02:45:00.000Z" },
    });
  });

  it("keeps legacy reporting-day URLs readable", () => {
    expect(parseDashboardQuery(new URLSearchParams("since=2026-11-11&until=2026-11-12")).dateValue).toEqual({
      kind: "custom",
      range: { sinceIso: "2026-11-10T16:00:00.000Z", untilIso: "2026-11-12T16:00:00.000Z" },
    });
  });

  it.each([
    "range=unsupported&compare=unsupported&compareFactor=4",
    "since=not-a-date&until=2026-11-12&compareFactor=NaN",
    "since=2026-11-12T02:00:00Z&until=2026-11-12T01:00:00Z&compareFactor=-2",
    "since=2026-11-12T01:00:00Z&until=2026-11-12T01:00:00Z&compareFactor=1.5",
  ])("falls back safely for invalid values: %s", (query) => {
    expect(parseDashboardQuery(new URLSearchParams(query))).toEqual({
      campaignId: "",
      dateValue: { kind: "preset", key: "24h" },
      compare: "off",
      compareFactor: 1,
    });
  });

  it("uses a valid preset when custom bounds are incomplete", () => {
    expect(parseDashboardQuery(new URLSearchParams("range=yesterday&since=2026-11-11")).dateValue).toEqual({
      kind: "preset",
      key: "yesterday",
    });
  });

  it("merges edits without dropping unrelated or repeated query parameters", () => {
    const existing = new URLSearchParams("source=bookmarked&tag=one&tag=two&campaign=4&since=old&until=old");
    const next = dashboardQueryParams(existing, {
      ...parseDashboardQuery(new URLSearchParams()),
      campaignId: "22",
      dateValue: { kind: "preset", key: "7d" },
      compare: "custom",
      compareFactor: 3,
    });
    expect(next.get("source")).toBe("bookmarked");
    expect(next.getAll("tag")).toEqual(["one", "two"]);
    expect(next.get("campaign")).toBe("22");
    expect(next.get("range")).toBe("7d");
    expect(next.get("compare")).toBe("custom");
    expect(next.get("compareFactor")).toBe("3");
    expect(next.has("since")).toBe(false);
    expect(next.has("until")).toBe(false);
    expect(existing.get("campaign")).toBe("4");
  });

  it("removes old Dashboard state when returning to defaults", () => {
    const next = dashboardQueryParams(
      new URLSearchParams("campaign=4&range=7d&since=old&until=old&compare=prev&compareFactor=7&keep=yes"),
      parseDashboardQuery(new URLSearchParams()),
    );
    expect(next.toString()).toBe("keep=yes");
  });

  it("round trips exact custom bounds, campaign and comparison", () => {
    const state = parseDashboardQuery(
      new URLSearchParams("campaign=22&since=2026-11-11T01:15:00.000Z&until=2026-11-12T02:45:00.000Z&compare=prev"),
    );
    const next = dashboardQueryParams(new URLSearchParams("range=7d"), state);
    expect(next.has("range")).toBe(false);
    expect(next.get("since")).toBe("2026-11-11T01:15:00.000Z");
    expect(next.get("until")).toBe("2026-11-12T02:45:00.000Z");
    expect(parseDashboardQuery(next)).toEqual(state);
  });

  it("serializes whole reporting days compactly", () => {
    const state = parseDashboardQuery(new URLSearchParams("since=2026-11-11&until=2026-11-12"));
    const next = dashboardQueryParams(new URLSearchParams(), state);
    expect(next.toString()).toBe("since=2026-11-11&until=2026-11-12");
  });

  it("keeps the chosen factor when comparison is temporarily off", () => {
    const state = { ...parseDashboardQuery(new URLSearchParams("compareFactor=14")), compare: "off" as const };
    expect(parseDashboardQuery(dashboardQueryParams(new URLSearchParams(), state)).compareFactor).toBe(14);
  });

  it("canonicalizes invalid Dashboard fields once while preserving other parameters", () => {
    const original = new URLSearchParams("range=bogus&since=broken&until=2026-11-12&keep=yes&tag=one&tag=two");
    const canonical = dashboardQueryParams(original, parseDashboardQuery(original));
    expect(canonical.toString()).toBe("keep=yes&tag=one&tag=two");
    expect(dashboardQueryParams(canonical, parseDashboardQuery(canonical)).toString()).toBe(canonical.toString());
  });
});

describe("Dashboard preferences", () => {
  it("uses the agreed persistent key and the current Dashboard defaults", () => {
    expect(DASHBOARD_PREFS_KEY).toBe("dashboard-prefs");
    expect(defaultDashboardPreferences()).toEqual({
      metrics: ["clicks", "uniques", "conversions", "cost", "revenue", "profit", "roi"],
      panels: ["campaignId", "landingId", "offerId", "sourceId"],
      panelColumns: ["clicks", "uniques", "conversions"],
      recentColumns: ["id", "ts", "campaign", "os", "browser", "ip", "dest"],
    });
  });

  it.each([null, "", "{broken", "null", "42", "[]", '"text"'])(
    "falls back to defaults for malformed storage: %s",
    (stored) => {
      expect(parseDashboardPreferences(stored)).toEqual(defaultDashboardPreferences());
    },
  );

  it("retains valid choices while filtering unsupported and duplicate values", () => {
    expect(
      parseDashboardPreferences(
        JSON.stringify({
          metrics: ["clicks", "unknown", "clicks", 42, "roi"],
          panels: ["country", "campaignId", "region", "city", "connection", "site", "country"],
          panelColumns: ["clicks", "payout"],
          recentColumns: ["id", "ip", "secret"],
          unknown: "ignored",
        }),
      ),
    ).toEqual({
      metrics: ["clicks", "roi"],
      panels: ["campaignId", "country"],
      panelColumns: ["clicks"],
      recentColumns: ["id", "ip"],
    });
  });

  it("allows explicit empty selections in every section", () => {
    const empty = { metrics: [], panels: [], panelColumns: [], recentColumns: [] };
    expect(parseDashboardPreferences(JSON.stringify(empty))).toEqual(empty);
  });

  it("fills missing or invalid sections with their own defaults", () => {
    const defaults = defaultDashboardPreferences();
    expect(parseDashboardPreferences('{"metrics":["clicks"],"panels":false,"panelColumns":null}')).toEqual({
      ...defaults,
      metrics: ["clicks"],
    });
  });

  it("accepts the existing backend-supported optional dimensions", () => {
    expect(parseDashboardPreferences('{"panels":["device","os","browser"]}').panels).toEqual([
      "device",
      "os",
      "browser",
    ]);
  });

  it("returns independent defaults so draft changes cannot mutate applied preferences", () => {
    const draft = defaultDashboardPreferences();
    draft.metrics.pop();
    draft.panels.push("country");
    const applied = defaultDashboardPreferences();
    expect(applied.metrics).toHaveLength(7);
    expect(applied.panels).not.toContain("country");
  });

  it("serializes validated choices for durable round trips", () => {
    const preferences = {
      ...defaultDashboardPreferences(),
      metrics: ["clicks", "roi"] as const,
      panels: ["country"] as const,
      recentColumns: ["id", "ip"] as const,
    };
    const serialized = serializeDashboardPreferences(preferences);
    expect(parseDashboardPreferences(serialized)).toEqual(preferences);
  });
});
