import { describe, expect, it } from "vitest";
import {
  monitoringActionLabel,
  monitoringConditionLabel,
  schemaActionLabel,
} from "../../../shared/flow-display-labels";
import {
  flowFilterCount,
  flowMonitoringCount,
  flowStatusLabel,
  flowTabCount,
  type FlowCountState,
} from "./flow-display";

describe("#299 Flow labels", () => {
  it("shows readable delivery statuses while preserving the persisted enum", () => {
    for (const [value, label] of [
      ["active", "Active"],
      ["inactive", "Inactive"],
    ])
      expect(flowStatusLabel(value)).toBe(label);
    // Unknown historical status passes through verbatim instead of manufacturing a label.
    expect(flowStatusLabel("draft")).toBe("draft");
    expect(flowStatusLabel("__proto__")).toBe("__proto__");
  });

  it("shows readable Schema Actions while preserving each submitted enum", () => {
    const actions = Object.freeze([
      ["show_text", "Show as text"],
      ["show_html", "Show as HTML"],
      ["show_404", "404 NotFound"],
      ["do_nothing", "Do nothing"],
      ["send_to_campaign", "Send to campaign"],
    ] as const);
    for (const [value, label] of actions) expect(schemaActionLabel(value)).toBe(label);
    expect(actions.map(([value]) => value)).toEqual([
      "show_text",
      "show_html",
      "show_404",
      "do_nothing",
      "send_to_campaign",
    ]);
  });

  it("uses separate Monitoring Condition and Action labels", () => {
    for (const [value, label] of [
      ["not_respond", "Does not respond"],
      ["url_is_down", "URL is down (legacy)"],
      ["contains", "Contains"],
      ["not_contains", "Not contains"],
      ["av_detected", "Antivirus detected"],
      ["always", "Always"],
    ])
      expect(monitoringConditionLabel(value)).toBe(label);
    for (const [value, label] of [
      ["disable_flow", "Disable flow"],
      ["do_nothing", "Do nothing"],
      ["replace_direct_url", "Replace to"],
      ["grab_from_page", "Grab from page"],
      ["webhook", "Webhook"],
    ])
      expect(monitoringActionLabel(value)).toBe(label);
    expect(monitoringConditionLabel("disable_flow")).toBe("disable_flow (unknown)");
    expect(monitoringActionLabel("not_respond")).toBe("not_respond (unknown)");
  });

  it("keeps unknown historical values diagnostic without treating prototype names as labels", () => {
    for (const label of [schemaActionLabel, monitoringConditionLabel, monitoringActionLabel]) {
      expect(label("future_action")).toBe("future_action (unknown)");
      expect(label("__proto__")).toBe("__proto__ (unknown)");
      expect(label("constructor")).toBe("constructor (unknown)");
      expect(label("")).toBe("Not selected");
    }
  });
});

describe("#299 Flow tab counts", () => {
  it("counts normalized legacy filter rows rather than values or metadata", () => {
    expect(flowFilterCount("")).toEqual({ status: "known", count: 0 });
    expect(
      flowFilterCount(JSON.stringify({ country: ["US", "CA"], keyword: ["vpn"], __mode: "OR", __negate: ["country"] })),
    ).toEqual({ status: "known", count: 2 });
  });

  it("counts duplicate v2 rows individually and does not mutate their configuration", () => {
    const source = JSON.stringify({
      version: 2,
      mode: "AND",
      rows: [
        { type: "country", values: ["US"], mode: "IS", valueMode: "OR", match: "exact" },
        { type: "country", values: ["CA", "GB"], mode: "IS", valueMode: "OR", match: "exact" },
      ],
    });
    expect(flowFilterCount(source)).toEqual({ status: "known", count: 2 });
    expect(JSON.parse(source).rows).toHaveLength(2);
  });

  it("reports malformed configuration as unavailable instead of a valid zero", () => {
    expect(flowFilterCount("{broken")).toEqual({ status: "error" });
    expect(flowFilterCount('{"version":2,"rows":"invalid"}')).toEqual({ status: "error" });
  });

  it("uses actual editor row count for incomplete drafts only while their source matches", () => {
    const source = '{"version":2,"rows":[{"type":"parameter","parameter":"","values":[]}]}';
    expect(flowFilterCount(source)).toEqual({ status: "error" });
    expect(flowFilterCount(source, { source, status: "known", count: 1 })).toEqual({ status: "known", count: 1 });
    expect(flowFilterCount("", { source, status: "known", count: 1 })).toEqual({ status: "known", count: 0 });
    expect(flowFilterCount(source, { source, status: "error" })).toEqual({ status: "error" });
  });

  it("counts all persisted tasks including paused and does not manufacture counts while unavailable", () => {
    const data = Object.freeze({ tasks: Object.freeze([{ state: "active" }, { state: "paused" }]) });
    expect(flowMonitoringCount({ isPending: false, isError: false, data })).toEqual({ status: "known", count: 2 });
    expect(flowMonitoringCount({ isPending: false, isError: false, data: { tasks: [] } })).toEqual({
      status: "known",
      count: 0,
    });
    expect(flowMonitoringCount({ isPending: true, isError: false })).toEqual({ status: "loading" });
    expect(flowMonitoringCount({ isPending: false, isError: true, data })).toEqual({ status: "error" });
    expect(flowMonitoringCount({ isPending: false, isError: false })).toEqual({ status: "error" });
    expect(data.tasks).toHaveLength(2);
  });

  it("gives visible and accessible singular, plural, loading and error descriptions", () => {
    const cases: ["Filters" | "Monitoring", FlowCountState, string, string][] = [
      ["Filters", { status: "known", count: 0 }, "Filters (0)", "0 filters"],
      ["Filters", { status: "known", count: 1 }, "Filters (1)", "1 filter"],
      ["Filters", { status: "known", count: 2 }, "Filters (2)", "2 filters"],
      ["Filters", { status: "loading" }, "Filters (…)", "Filter count loading"],
      ["Filters", { status: "error" }, "Filters (?)", "Filter count unavailable"],
      ["Monitoring", { status: "known", count: 0 }, "Monitoring (0)", "0 monitoring tasks"],
      ["Monitoring", { status: "known", count: 1 }, "Monitoring (1)", "1 monitoring task"],
      ["Monitoring", { status: "known", count: 2 }, "Monitoring (2)", "2 monitoring tasks"],
      ["Monitoring", { status: "loading" }, "Monitoring (…)", "Monitoring task count loading"],
      ["Monitoring", { status: "error" }, "Monitoring (?)", "Monitoring task count unavailable"],
    ];
    for (const [tab, count, text, description] of cases)
      expect(flowTabCount(tab, count)).toEqual({ text, description });
  });
});
