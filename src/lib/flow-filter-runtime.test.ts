import { describe, expect, it } from "vitest";
import { parseFlowFilters } from "../../shared/flow-filters";
import { normalizeClickInput } from "./click-input";
import { evaluateFlowFilters, type FlowFilterDependencies } from "./flow-filter-runtime";

function evaluate(
  rows: unknown[],
  options: {
    mode?: "AND" | "OR";
    url?: string;
    cf?: Record<string, unknown>;
    now?: number;
    ip?: string;
    headers?: Headers;
    dependencies?: FlowFilterDependencies;
  } = {},
) {
  const parsed = parseFlowFilters({ version: 2, mode: options.mode ?? "AND", rows });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  const input = normalizeClickInput({
    url: new URL(options.url ?? "https://track.test/c/t"),
    cf: options.cf,
    now: options.now,
    ip: options.ip,
    headers: options.headers,
  });
  return evaluateFlowFilters(parsed.config, input, options.dependencies);
}

describe("numeric Flow filters", () => {
  const base = normalizeClickInput({ url: new URL("https://track.test/c/t") });
  const withValue = (type: string, value: string) => ({
    ...base,
    values: { ...base.values, [type]: { state: "available" as const, value } },
  });
  const config = (type: string, match: string, values: string[]) => {
    const parsed = parseFlowFilters(JSON.stringify({ version: 2, mode: "AND", rows: [{ type, match, values }] }));
    if (!parsed.ok) throw new Error(parsed.issues.map((issue) => issue.message).join(";"));
    return parsed.config;
  };

  it("compares numeric thresholds", () => {
    expect(
      evaluateFlowFilters(config("edge_delivery_rate", "lt", ["5000"]), withValue("edge_delivery_rate", "4800")).state,
    ).toBe("match");
    expect(
      evaluateFlowFilters(config("edge_delivery_rate", "lt", ["5000"]), withValue("edge_delivery_rate", "5000")).state,
    ).toBe("no_match");
    expect(
      evaluateFlowFilters(config("client_tcp_rtt", "gte", ["300"]), withValue("client_tcp_rtt", "300")).state,
    ).toBe("match");
    expect(evaluateFlowFilters(config("bot_score", "neq", ["90"]), withValue("bot_score", "91")).state).toBe("match");
  });

  it("treats a missing request value as unavailable, not zero", () => {
    expect(evaluateFlowFilters(config("client_quic_rtt", "lt", ["50"]), base).state).toBe("unavailable");
    expect(evaluateFlowFilters(config("client_quic_rtt", "lt", ["50"]), withValue("client_quic_rtt", "0")).state).toBe(
      "match",
    );
  });
});

describe("Flow filters evaluate actual normalized input", () => {
  it("treats the question-mark mask as exactly one digit", () => {
    const rows = [{ type: "keyword", match: "mask", values: ["shoe?*"] }];
    expect(evaluate(rows, { url: "https://track.test/c/t?keyword=shoe7sale" }).state).toBe("match");
    expect(evaluate(rows, { url: "https://track.test/c/t?keyword=shoeXsale" }).state).toBe("no_match");
    expect(evaluate(rows, { url: "https://track.test/c/t?keyword=shoe" }).state).toBe("no_match");
    expect(
      evaluate([{ type: "keyword", match: "mask", values: ["*?tail"] }], {
        url: "https://track.test/c/t?keyword=prefix7tail",
      }).state,
    ).toBe("match");
  });
  it("supports row AND/OR, repeated types and independent multi-value AND/OR", () => {
    const rows = [
      { type: "keyword", match: "contains", values: ["shoe", "sale"], valueMode: "AND" },
      { type: "keyword", values: ["fake"], mode: "IS_NOT" },
    ];
    expect(evaluate(rows, { url: "https://track.test/c/t?keyword=shoe+sale" }).state).toBe("match");
    expect(evaluate(rows, { url: "https://track.test/c/t?keyword=shoe" }).state).toBe("no_match");
    expect(
      evaluate(
        [
          { type: "country", values: ["US"] },
          { type: "keyword", values: ["sale"] },
        ],
        { mode: "OR", url: "https://track.test/c/t?keyword=sale" },
      ).state,
    ).toBe("match");
  });

  it("never inverts unknown data into an IS NOT match, including @empty", () => {
    for (const values of [["US"], ["@empty"]]) {
      const result = evaluate([{ type: "country", values, mode: "IS_NOT" }]);
      expect(result.state).toBe("unavailable");
      expect(result.rows[0]).toMatchObject({ state: "unavailable", reason: "input_unavailable" });
    }
  });

  it("does not turn invalid legacy filter values into an IS NOT match", () => {
    for (const filters of [
      '{"country":["USA"],"__negate":["country"]}',
      '{"date":["bad-date"],"__negate":["date"]}',
      '{"uniqueness":["true"],"bot":["maybe"],"__negate":["bot"]}',
    ]) {
      const parsed = parseFlowFilters(filters);
      if (!parsed.ok) throw new Error("expected preserved legacy configuration");
      const input = normalizeClickInput({ url: new URL("https://track.test/c/t"), cf: { country: "US" } });
      expect(evaluateFlowFilters(parsed.config, input, { unique: true }).state).toBe("unavailable");
    }
  });

  it("preserves empty and invalid legacy uniqueness rows", () => {
    const input = normalizeClickInput({ url: new URL("https://track.test/c/t") });
    for (const values of [[], [" "]]) {
      const parsed = parseFlowFilters({ uniqueness: values });
      if (!parsed.ok) throw new Error("expected preserved legacy configuration");
      expect(evaluateFlowFilters(parsed.config, input)).toMatchObject({
        state: "match",
        rows: [{ state: "ignored", reason: "empty_values" }],
      });
    }
    const invalid = parseFlowFilters({ uniqueness: ["maybe"], __negate: ["uniqueness"] });
    if (!invalid.ok) throw new Error("expected preserved legacy configuration");
    expect(evaluateFlowFilters(invalid.config, input, { unique: false })).toMatchObject({
      state: "unavailable",
      rows: [{ reason: "invalid_configuration" }],
    });
  });

  it("trims the legacy uniqueness false sentinel before applying its mode", () => {
    const parsed = parseFlowFilters({ uniqueness: [" false "] });
    if (!parsed.ok) throw new Error("expected preserved legacy configuration");
    const input = normalizeClickInput({ url: new URL("https://track.test/c/t") });
    expect(evaluateFlowFilters(parsed.config, input, { unique: false }).state).toBe("match");
    expect(evaluateFlowFilters(parsed.config, input, { unique: true }).state).toBe("no_match");
  });

  it("defaults new Keyword rows to exact matches while preserving legacy contains", () => {
    expect(
      evaluate([{ type: "keyword", values: ["shoe"] }], { url: "https://track.test/c/t?keyword=shoes" }).state,
    ).toBe("no_match");
    const old = parseFlowFilters('{"keyword":["shoe"]}');
    if (!old.ok) throw new Error("expected legacy configuration");
    expect(
      evaluateFlowFilters(old.config, normalizeClickInput({ url: new URL("https://track.test/c/t?keyword=shoes") }))
        .state,
    ).toBe("match");
  });

  it("distinguishes known empty request fields from missing enrichment", () => {
    expect(evaluate([{ type: "keyword", values: ["@empty"] }]).state).toBe("match");
    expect(evaluate([{ type: "keyword", values: ["@empty"], mode: "IS_NOT" }]).state).toBe("no_match");
    expect(evaluate([{ type: "proxy", values: ["false"], mode: "IS_NOT" }]).state).toBe("unavailable");
  });

  it("matches the IP reputation provider values (proxy / ip_class)", () => {
    const parsed = parseFlowFilters({
      version: 2,
      mode: "AND",
      rows: [
        { type: "proxy", values: ["true"] },
        { type: "ip_class", values: ["vpn", "tor"] },
      ],
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    const base = normalizeClickInput({ url: new URL("https://track.test/c/t") });
    const value = (value: string) => ({ state: "available" as const, value });
    const vpn = { ...base, values: { ...base.values, proxy: value("true"), ip_class: value("vpn") } };
    expect(evaluateFlowFilters(parsed.config, vpn).state).toBe("match");
    const hosting = { ...base, values: { ...base.values, proxy: value("true"), ip_class: value("hosting") } };
    expect(evaluateFlowFilters(parsed.config, hosting).state).toBe("no_match");
    const clean = { ...base, values: { ...base.values, proxy: value("false"), ip_class: value("clean") } };
    expect(evaluateFlowFilters(parsed.config, clean).state).toBe("no_match");
    // 分类不可用时行 unavailable（fail-closed，不入选 Flow）。
    expect(evaluateFlowFilters(parsed.config, base).state).toBe("unavailable");
  });

  it("uses strong three-state boolean combinations", () => {
    const unavailable = { type: "country", values: ["US"] };
    const matched = { type: "empty_referrer", values: ["true"] };
    const rejected = { type: "empty_referrer", values: ["false"] };
    expect(evaluate([unavailable, matched]).state).toBe("unavailable");
    expect(evaluate([unavailable, rejected]).state).toBe("no_match");
    expect(evaluate([unavailable, matched], { mode: "OR" }).state).toBe("match");
    expect(evaluate([unavailable, rejected], { mode: "OR" }).state).toBe("unavailable");
  });

  it("matches masks as whole strings with only * wildcard", () => {
    expect(
      evaluate([{ type: "parameter", parameter: "p", match: "mask", values: ["abc*xyz"] }], {
        url: "https://track.test/c/t?p=abcdefxyz",
      }).state,
    ).toBe("match");
    expect(
      evaluate([{ type: "parameter", parameter: "p", match: "mask", values: ["abc*xyz"] }], {
        url: "https://track.test/c/t?p=xabcdefxyz",
      }).state,
    ).toBe("no_match");
    expect(
      evaluate([{ type: "parameter", parameter: "p", match: "mask", values: ["a.b[1]*"] }], {
        url: "https://track.test/c/t?p=a.b[1]rest",
      }).state,
    ).toBe("match");
  });

  it.each([
    ["192.0.2.0/24", "192.0.2.9", "match"],
    ["::ffff:192.0.2.0/120", "::ffff:192.0.2.9", "match"],
    ["::ffff:192.0.2.0/120", "192.0.2.9", "match"],
    ["::ffff:192.0.2.0/120", "::ffff:192.0.3.9", "no_match"],
    ["::ffff:192.0.2.0/120", "2001:db8::9", "no_match"],
    ["192.0.2.10-192.0.2.20", "192.0.2.20", "match"],
    ["192.0.2.10-192.0.2.20", "192.0.2.21", "no_match"],
    ["2001:db8::/32", "2001:db8:1::9", "match"],
    ["2001:db8::/32", "2001:db9::9", "no_match"],
  ])("matches IP rule %s against %s", (rule, ip, state) => {
    expect(evaluate([{ type: "ip", values: [rule] }], { ip }).state).toBe(state);
  });

  it("evaluates GEO, Sub ID 30 and parameter predicates", () => {
    expect(
      evaluate(
        [
          { type: "region", values: ["US_NY"] },
          { type: "city", values: ["new york"] },
          { type: "sub_id_30", values: ["last"] },
          { type: "parameter", parameter: "extra", values: ["right"] },
        ],
        {
          cf: { country: "US", regionCode: "NY", city: "New York" },
          url: "https://track.test/c/t?sub_id_30=last&extra=right",
        },
      ).state,
    ).toBe("match");
  });

  it("uses the specified IANA timezone and handles overnight hour ranges", () => {
    const now = Date.parse("2026-11-10T16:30:00.000Z");
    const rows = [
      { type: "date", values: ["2026-11-11"], timezone: "Asia/Shanghai" },
      { type: "day_of_week", values: ["3"], timezone: "Asia/Shanghai" },
      { type: "time_of_day", values: ["22:00-02:00"], timezone: "Asia/Shanghai" },
    ];
    expect(evaluate(rows, { now }).state).toBe("match");
    expect(
      evaluate([{ type: "time_of_day", values: ["00:30-01:00"], timezone: "Asia/Shanghai" }], {
        now: Date.parse("2026-11-10T17:00:00Z"),
      }).state,
    ).toBe("no_match");
  });

  it("takes Campaign timezone only when a row has no explicit timezone", () => {
    expect(
      evaluate([{ type: "date", values: ["2026-11-11"] }], {
        now: Date.parse("2026-11-10T16:30:00Z"),
        dependencies: { timezone: "Asia/Shanghai" },
      }).state,
    ).toBe("match");
  });

  it.each(["per_hour", "rolling_24h", "all_time"] as const)(
    "uses only the injected %s count and supports IS NOT",
    (window) => {
      const row = { type: "limit_clicks", values: ["10"], window };
      expect(evaluate([row], { dependencies: { clickCounts: { [window]: 9 } } }).state).toBe("match");
      expect(evaluate([row], { dependencies: { clickCounts: { [window]: 10 } } }).state).toBe("no_match");
      expect(evaluate([{ ...row, mode: "IS_NOT" }], { dependencies: { clickCounts: { [window]: 10 } } }).state).toBe(
        "match",
      );
      expect(evaluate([{ ...row, mode: "IS_NOT" }]).state).toBe("unavailable");
    },
  );

  it("rejects invalid injected counts as unavailable and never silently uses zero", () => {
    for (const count of [null, Number.NaN, -1, Number.POSITIVE_INFINITY]) {
      expect(
        evaluate([{ type: "limit_clicks", values: ["10"] }], { dependencies: { clickCounts: { rolling_24h: count } } })
          .state,
      ).toBe("unavailable");
    }
  });

  it("uses actual uniqueness dependency rather than a token field", () => {
    expect(evaluate([{ type: "uniqueness", values: ["true"] }], { dependencies: { unique: true } }).state).toBe(
      "match",
    );
    expect(
      evaluate([{ type: "uniqueness", values: ["true"], mode: "IS_NOT" }], { dependencies: { unique: false } }).state,
    ).toBe("match");
    expect(evaluate([{ type: "uniqueness", values: ["true"] }]).state).toBe("unavailable");
  });

  it("keeps empty legacy editor rows ignored but unknown configured types unavailable", () => {
    const empty = parseFlowFilters('{"country":[]}');
    const unknown = parseFlowFilters('{"new_unknown":["x"]}');
    if (!empty.ok || !unknown.ok) throw new Error("expected valid legacy documents");
    const input = normalizeClickInput({ url: new URL("https://track.test/c/t") });
    expect(evaluateFlowFilters(empty.config, input).state).toBe("match");
    expect(evaluateFlowFilters(unknown.config, input)).toMatchObject({
      state: "unavailable",
      rows: [{ reason: "unknown_filter" }],
    });
  });
});

describe("visitor_revisited filter", () => {
  it("matches when the visitor recently visited the offer (within window)", () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const state = evaluate(
      [{ type: "visitor_revisited", values: ["offer:143:1"], mode: "IS", valueMode: "OR", match: "exact" }],
      { now: nowMs, dependencies: { recentVisits: { offers: { "143": nowSec - 30 } } } },
    );
    expect(state.state).toBe("match");
  });

  it("does not match when the revisit is older than the window", () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const state = evaluate(
      [{ type: "visitor_revisited", values: ["offer:143:1"], mode: "IS", valueMode: "OR", match: "exact" }],
      { now: nowMs, dependencies: { recentVisits: { offers: { "143": nowSec - 90 } } } },
    );
    expect(state.state).toBe("no_match");
  });

  it("matches campaign revisits and supports IS_NOT", () => {
    const nowMs = 1_700_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const hit = evaluate(
      [{ type: "visitor_revisited", values: ["campaign:59:5"], mode: "IS", valueMode: "OR", match: "exact" }],
      { now: nowMs, dependencies: { recentVisits: { campaigns: { "59": nowSec - 60 } } } },
    );
    expect(hit.state).toBe("match");

    const notHit = evaluate(
      [{ type: "visitor_revisited", values: ["campaign:59:5"], mode: "IS_NOT", valueMode: "OR", match: "exact" }],
      { now: nowMs, dependencies: { recentVisits: { campaigns: { "59": nowSec - 60 } } } },
    );
    expect(notHit.state).toBe("no_match");
  });

  it("is unavailable (not matching) when no recent-visits history is provided", () => {
    const state = evaluate(
      [{ type: "visitor_revisited", values: ["offer:143:1"], mode: "IS", valueMode: "OR", match: "exact" }],
      {},
    );
    expect(state.state).toBe("unavailable");
  });

  it("rejects malformed specs at parse time", () => {
    const { parseVisitorRevisitedSpec } = { parseVisitorRevisitedSpec: null as never };
    void parseVisitorRevisitedSpec;
    expect(() =>
      evaluate([{ type: "visitor_revisited", values: ["offer:143"], mode: "IS", valueMode: "OR", match: "exact" }], {
        dependencies: { recentVisits: { offers: { "143": 0 } } },
      }),
    ).toThrow();
  });
});
