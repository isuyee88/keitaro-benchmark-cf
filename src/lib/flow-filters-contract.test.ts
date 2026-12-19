import { describe, expect, it, vi } from "vitest";
import {
  FLOW_FILTER_CATALOG,
  FLOW_FILTER_VERSION,
  parseFlowFilters,
  parseInboundAliases,
  serializeFlowFilters,
} from "../../shared/flow-filters";
import { normalizeClickInput } from "./click-input";
import { evaluateFlowFilters, flowRegexEnabled } from "./flow-filter-runtime";
import { matchesNormalizedFlow, resetFlowFilterUnavailableWarnCacheForTest } from "./flow-filter-match";
import { FLOW_FILTER_TELEMETRY_INDEX } from "./flow-filter-telemetry";
import type { FlowConfig } from "./flow-config";

describe("shared Flow filter contract", () => {
  it.each([null, undefined, "", "  "])("treats %s as no configured filters", (value) => {
    expect(parseFlowFilters(value)).toMatchObject({
      ok: true,
      source: "empty",
      config: { version: 2, mode: "AND", rows: [] },
    });
    expect(FLOW_FILTER_VERSION).toBe(2);
  });

  it("adapts legacy casing, mode, IS NOT and the uniqueness false sentinel", () => {
    const result = parseFlowFilters(
      JSON.stringify({
        __mode: "OR",
        country: [" US ", "CA"],
        sourceId: ["12"],
        uniqueness: ["false"],
        limit_clicks: ["5000"],
        __negate: ["country"],
      }),
    );
    expect(result).toMatchObject({
      ok: true,
      source: "legacy",
      config: {
        mode: "OR",
        rows: [
          { type: "country", mode: "IS_NOT", values: ["US", "CA"], valueMode: "OR" },
          { type: "sourceid", mode: "IS", values: ["12"] },
          { type: "uniqueness", mode: "IS_NOT", values: ["true"] },
          { type: "limit_clicks", mode: "IS", values: ["5000"], window: "rolling_24h" },
        ],
      },
    });
  });

  it("parses numeric comparison rows and rejects incompatible matching", () => {
    const parsed = parseFlowFilters(
      JSON.stringify({
        version: 2,
        mode: "AND",
        rows: [
          { type: "edge_delivery_rate", values: ["5000"], match: "lt" },
          { type: "client_tcp_rtt", values: ["300"], match: "gte" },
          { type: "as_organization", values: ["Example ISP"], match: "contains" },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    expect(parsed.ok && parsed.config.rows.map((row) => row.match)).toEqual(["lt", "gte", "contains"]);

    for (const row of [
      { type: "edge_delivery_rate", values: ["5000"], match: "contains" },
      { type: "edge_delivery_rate", values: ["not-a-number"], match: "gt" },
      { type: "as_organization", values: ["Example"], match: "gt" },
    ]) {
      expect(parseFlowFilters(JSON.stringify({ version: 2, mode: "AND", rows: [row] })).ok).toBe(false);
    }
  });

  it("lists request-time network fields and excludes decision-derived fields", () => {
    const types = new Set(FLOW_FILTER_CATALOG.map((item) => item.type));
    for (const type of [
      "edge_delivery_rate",
      "client_tcp_rtt",
      "client_quic_rtt",
      "asn_number",
      "as_organization",
      "bot_score",
      "bot_management_score",
      "client_trust_score",
      "verified_bot_category",
      "ja3_hash",
      "ja4",
      "colo",
      "http_protocol",
      "tls_version",
      "tls_cipher",
      "ip_timezone",
      "continent_code",
      "postal_code",
      "region_code",
      "is_eu_country",
      "request_priority",
      "client_accept_encoding",
      "sec_ch_ua",
      "sec_ch_ua_platform",
      "sec_ch_ua_mobile",
    ])
      expect(types.has(type)).toBe(true);
    for (const type of ["flowId", "offerId", "landingId", "revenue", "conversions"])
      expect(types.has(type)).toBe(false);
    expect(new Set(FLOW_FILTER_CATALOG.map((item) => item.type)).size).toBe(FLOW_FILTER_CATALOG.length);
  });

  it("retains unknown legacy filters as observable unavailable rows", () => {
    expect(parseFlowFilters('{"custom_unknown":["x"]}')).toMatchObject({
      ok: true,
      source: "legacy",
      warnings: ["unknown_filter:custom_unknown"],
      config: { rows: [{ type: "custom_unknown", values: ["x"] }] },
    });
  });

  it("retains multiple rows of one type and the inner relation", () => {
    const input = {
      version: 2,
      mode: "AND",
      rows: [
        { type: "keyword", values: ["shoe", "sale"], valueMode: "AND" },
        { type: "keyword", values: ["fake"], mode: "IS_NOT" },
      ],
    };
    const parsed = parseFlowFilters(input);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("expected valid v2 filters");
    expect(parsed.config.rows).toHaveLength(2);
    expect(parsed.config.rows[0]).toMatchObject({ match: "exact", valueMode: "AND" });
    expect(parseFlowFilters(serializeFlowFilters(parsed.config))).toMatchObject({ config: parsed.config });
    expect(input.rows[0]).not.toHaveProperty("mode");
  });

  it.each(["{bad", "[]", '{"country":5}', '{"__mode":"X"}', '{"version":3,"rows":[]}'])(
    "rejects damaged configuration instead of erasing it: %s",
    (value) => {
      expect(parseFlowFilters(value)).toMatchObject({ ok: false, reason: "invalid_configuration" });
    },
  );

  it.each([
    { type: "not_a_filter", values: ["x"] },
    { type: "country", values: ["US"], surprise: true },
    { type: "country", values: ["US"], match: "regex" },
    { type: "edge_delivery_rate", values: ["100"], match: "regex" },
    { type: "keyword", values: ["(a+)+"], match: "regex" },
    { type: "keyword", values: ["(.*)*"], match: "regex" },
    { type: "keyword", values: ["a\\1"], match: "regex" },
    { type: "keyword", values: ["(?=foo)bar"], match: "regex" },
    { type: "keyword", values: ["(?!foo)bar"], match: "regex" },
    { type: "keyword", values: ["(?<=foo)bar"], match: "regex" },
    { type: "keyword", values: ["(?<!foo)bar"], match: "regex" },
    { type: "keyword", values: ["[unclosed"], match: "regex" },
    { type: "keyword", values: ["a".repeat(257)], match: "regex" },
    { type: "keyword", values: ["@regexp(a+)+$"] },
    { type: "parameter", values: ["x"] },
    { type: "country", values: ["USA"] },
    { type: "limit_clicks", values: ["0"] },
    { type: "limit_clicks", values: ["1.5"] },
    { type: "limit_clicks", values: ["100"], window: "midnight" },
    { type: "date", values: ["2026-02-30"] },
    { type: "day_of_week", values: ["8"] },
    { type: "time_of_day", values: ["25:00-26:00"] },
    { type: "time_of_day", values: ["11:00-12:00"], timezone: "Mars/Olympus" },
    { type: "ip", values: ["999.0.0.1"] },
    { type: "ip", values: ["10.0.0.1-10.0.0.0"] },
    { type: "ip", values: ["2001:db8::1%eth0-2001:db8::2%eth0"] },
  ])("rejects an unsupported or invalid new row: %j", (row) => {
    expect(parseFlowFilters({ version: 2, rows: [row] }).ok).toBe(false);
  });

  it("accepts explicit masks, IP ranges, all count windows and time ranges", () => {
    const rows = [
      { type: "parameter", parameter: "campaign.term", values: ["*shoe*"], match: "mask" },
      { type: "ip", values: ["192.0.2.1-192.0.2.99", "2001:db8::/32"] },
      { type: "date", values: ["2026-11-01..2026-11-10"] },
      { type: "time_of_day", values: ["22:00-02:00"], timezone: "Asia/Shanghai" },
      ...["per_hour", "rolling_24h", "all_time"].map((window) => ({ type: "limit_clicks", window, values: ["5000"] })),
    ];
    expect(parseFlowFilters({ version: 2, rows }).ok).toBe(true);
  });

  it("bounds config size, rows and values", () => {
    expect(parseFlowFilters("x".repeat(32769)).ok).toBe(false);
    expect(
      parseFlowFilters({ version: 2, rows: Array.from({ length: 51 }, () => ({ type: "country", values: ["US"] })) })
        .ok,
    ).toBe(false);
    expect(
      parseFlowFilters({ version: 2, rows: [{ type: "keyword", values: Array.from({ length: 51 }, () => "x") }] }).ok,
    ).toBe(false);
    expect(
      parseFlowFilters({
        version: 2,
        rows: [{ type: "keyword", values: Array.from({ length: 20 }, () => "x".repeat(2048)) }],
      }).ok,
    ).toBe(false);
  });

  it("rejects unknown ip_class filter values", () => {
    const bad = parseFlowFilters({ version: 2, rows: [{ type: "ip_class", values: ["unclassified"] }] });
    expect(bad.ok).toBe(false);
    const good = parseFlowFilters({ version: 2, rows: [{ type: "ip_class", values: ["vpn", "tor"] }] });
    expect(good.ok).toBe(true);
  });

  it("declares input dependencies and unavailable provider capabilities honestly", () => {
    expect(FLOW_FILTER_CATALOG.find((item) => item.type === "region")).toMatchObject({
      dependency: "geo",
      availability: "supported",
    });
    expect(FLOW_FILTER_CATALOG.find((item) => item.type === "proxy")).toMatchObject({
      dependency: "provider",
      availability: "supported",
    });
    expect(FLOW_FILTER_CATALOG.find((item) => item.type === "ip_class")).toMatchObject({
      dependency: "provider",
      availability: "supported",
      group: "GEO",
    });
    expect(FLOW_FILTER_CATALOG.find((item) => item.type === "operator")).toMatchObject({
      availability: "provider_required",
    });
    expect(FLOW_FILTER_CATALOG.filter((item) => /^sub_id_\d+$/.test(item.type))).toHaveLength(10);
  });
});

describe("removed Sub ID slots (sub_id_11..30)", () => {
  it("drops stored v2 and legacy filter rows instead of rejecting the Flow", () => {
    const v2 = parseFlowFilters({
      version: 2,
      mode: "AND",
      rows: [
        { type: "sub_id_1", values: ["a"], mode: "IS", valueMode: "OR" },
        { type: "sub_id_30", values: ["b"], mode: "IS", valueMode: "OR" },
      ],
    });
    expect(v2.ok && v2.config.rows.map((row) => row.type)).toEqual(["sub_id_1"]);
    const legacy = parseFlowFilters({ sub_id_2: ["a"], sub_id_15: ["b"] });
    expect(legacy.ok && legacy.config.rows.map((row) => row.type)).toEqual(["sub_id_2"]);
    expect(legacy.ok && legacy.warnings).toEqual([]);
  });
});

describe("inbound aliases are separate from outbound templates", () => {
  it("normalizes explicit aliases without mutating them", () => {
    const raw = { keyword: " kw, term, kw ", sub_id_10: ["aff10", "last"], sub_id_30: ["removed"] };
    expect(parseInboundAliases(raw)).toEqual({
      ok: true,
      aliases: { keyword: ["kw", "term"], sub_id_10: ["aff10", "last"] },
    });
    expect(raw.keyword).toBe(" kw, term, kw ");
  });

  it.each([
    [{ name: "kw", value: "{keyword}" }],
    { keyword: "{keyword}" },
    { sub_id_31: "overflow" },
    { keyword: ["bad&name"] },
    JSON.parse('{"__proto__":["x"]}'),
  ])("rejects outbound rows, templates and invalid inbound keys: %j", (raw) => {
    expect(parseInboundAliases(raw)).toMatchObject({ ok: false });
  });
});

describe("bounded regex flow filters (#1190 F3)", () => {
  it("accepts and round-trips safe regex patterns on text and parameter filters", () => {
    const input = {
      version: 2,
      mode: "AND" as const,
      rows: [
        { type: "keyword", match: "regex" as const, values: ["^shoe-[0-9]{1,4}$", "^(sneaker|boot)$"] },
        { type: "parameter", parameter: "utm_campaign", match: "regex" as const, values: ["^/api/v[0-9]+$"] },
        { type: "referrer", match: "regex" as const, values: ["\\(promo\\)+", "[a-z+]+"] },
      ],
    };
    const parsed = parseFlowFilters(input);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) throw new Error("expected valid bounded regex config");
    expect(parseFlowFilters(serializeFlowFilters(parsed.config))).toMatchObject({ ok: true, config: parsed.config });
  });

  it("rejects nested quantifiers, backreferences, lookarounds, syntax errors and >256 char patterns", () => {
    for (const pattern of [
      "(a+)+",
      "(.*)*",
      "((a|b)+)*",
      "([a-z]+)+",
      "(a?)+",
      "(a)\\1",
      "(?=abc)def",
      "(?!abc)def",
      "(?<=abc)def",
      "(?<!abc)def",
      "(unclosed",
      "x".repeat(257),
    ]) {
      const res = parseFlowFilters({
        version: 2,
        mode: "AND",
        rows: [{ type: "keyword", match: "regex", values: [pattern] }],
      });
      expect(res.ok, `expected pattern to be rejected: ${pattern}`).toBe(false);
    }
  });

  it("evaluates valid regex match/no_match and handles >512 char inputs as unavailable", () => {
    const parsed = parseFlowFilters({
      version: 2,
      mode: "AND",
      rows: [{ type: "keyword", match: "regex", values: ["^shoe-[0-9]+$"] }],
    });
    if (!parsed.ok) throw new Error("expected valid config");

    const hit = normalizeClickInput({ url: new URL("https://track.test/c/t?keyword=SHOE-42") });
    expect(evaluateFlowFilters(parsed.config, hit).state).toBe("match");

    const miss = normalizeClickInput({ url: new URL("https://track.test/c/t?keyword=shoe-abc") });
    expect(evaluateFlowFilters(parsed.config, miss).state).toBe("no_match");

    const oversized = normalizeClickInput({ url: new URL(`https://track.test/c/t?keyword=${"a".repeat(513)}`) });
    expect(evaluateFlowFilters(parsed.config, oversized)).toMatchObject({
      state: "unavailable",
      rows: [{ type: "keyword", state: "unavailable", reason: "input_unavailable" }],
    });

    const isNotParsed = parseFlowFilters({
      version: 2,
      mode: "AND",
      rows: [{ type: "keyword", match: "regex", mode: "IS_NOT", values: ["^shoe-[0-9]+$"] }],
    });
    if (!isNotParsed.ok) throw new Error("expected valid config");
    expect(evaluateFlowFilters(isNotParsed.config, oversized).state).toBe("unavailable");
  });

  it("respects FLOW_REGEX_ENABLED kill-switch and three-state logic", () => {
    expect(flowRegexEnabled(undefined)).toBe(true);
    expect(flowRegexEnabled({ FLOW_REGEX_ENABLED: "on" })).toBe(true);
    expect(flowRegexEnabled({ FLOW_REGEX_ENABLED: "off" })).toBe(false);
    expect(flowRegexEnabled({ FLOW_REGEX_ENABLED: "false" })).toBe(false);
    expect(flowRegexEnabled({ FLOW_REGEX_ENABLED: "0" })).toBe(false);

    const parsed = parseFlowFilters({
      version: 2,
      mode: "OR",
      rows: [
        { type: "keyword", match: "regex", mode: "IS_NOT", values: ["^bad$"] },
        { type: "empty_referrer", values: ["true"] },
      ],
    });
    if (!parsed.ok) throw new Error("expected valid config");
    const input = normalizeClickInput({ url: new URL("https://track.test/c/t?keyword=ok") });

    // Kill-switch off: regex row becomes unavailable (not inverted to match), OR falls through to empty_referrer=true -> match
    expect(evaluateFlowFilters(parsed.config, input, { env: { FLOW_REGEX_ENABLED: "off" } })).toMatchObject({
      state: "match",
      rows: [
        { type: "keyword", state: "unavailable", reason: "unsupported_pattern" },
        { type: "empty_referrer", state: "match" },
      ],
    });

    // When the other OR branch is no_match, overall state is unavailable
    const withReferrer = normalizeClickInput({
      url: new URL("https://track.test/c/t?keyword=ok"),
      headers: new Headers({ referer: "https://example.com" }),
    });
    expect(evaluateFlowFilters(parsed.config, withReferrer, { env: { FLOW_REGEX_ENABLED: "off" } }).state).toBe(
      "unavailable",
    );
  });

  it("evicts older compiled regexes beyond the bounded LRU cache", () => {
    const input = normalizeClickInput({ url: new URL("https://track.test/c/t?keyword=val-260") });
    for (let i = 0; i < 270; i++) {
      const parsed = parseFlowFilters({
        version: 2,
        mode: "AND",
        rows: [{ type: "keyword", match: "regex", values: [`^val-${i}$`] }],
      });
      if (!parsed.ok) throw new Error(`failed at ${i}`);
      const res = evaluateFlowFilters(parsed.config, input);
      expect(res.state).toBe(i === 260 ? "match" : "no_match");
    }
  });
});

describe("flow_filter_unavailable per-campaign 60s warn rate limit (#1190 F1)", () => {
  it("emits at most one warn per campaign per 60s", () => {
    resetFlowFilterUnavailableWarnCacheForTest();
    const warns: unknown[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warns.push(args[0]);
    };
    try {
      const makeFlow = (flowId: string, campaignId: string): FlowConfig => ({
        flowId,
        campaignId,
        offerId: "o1",
        landingId: null,
        isDefault: 0,
        state: "active",
        filters: JSON.stringify({ version: 2, mode: "AND", rows: [{ type: "country", values: ["US"] }] }),
        weight: 100,
        position: 1,
      });
      const baseNow = 1_700_000_000_000;
      const inputAt = (now: number) => normalizeClickInput({ url: new URL("https://track.test/c/t"), now });

      expect(matchesNormalizedFlow(makeFlow("f1", "c1"), inputAt(baseNow), true, null)).toBe(false);
      expect(matchesNormalizedFlow(makeFlow("f2", "c1"), inputAt(baseNow + 10_000), true, null)).toBe(false);
      expect(matchesNormalizedFlow(makeFlow("f3", "c2"), inputAt(baseNow + 15_000), true, null)).toBe(false);
      expect(warns).toHaveLength(2);

      // Same campaign after 60s emits again
      expect(matchesNormalizedFlow(makeFlow("f1", "c1"), inputAt(baseNow + 60_000), true, null)).toBe(false);
      expect(warns).toHaveLength(3);
    } finally {
      console.warn = origWarn;
      resetFlowFilterUnavailableWarnCacheForTest();
    }
  });
});

describe("flow_filter_unavailable AE telemetry (#1190 D4 F3)", () => {
  it("writes a rate-limited AE point readable by the capability/health probe", () => {
    resetFlowFilterUnavailableWarnCacheForTest();
    const writeDataPoint = vi.fn();
    const env = { CACHE_AE: { writeDataPoint } } as any;
    const makeFlow = (flowId: string, campaignId: string): FlowConfig => ({
      flowId,
      campaignId,
      offerId: "o1",
      landingId: null,
      isDefault: 0,
      state: "active",
      // limit_clicks with null counts deterministically evaluates to unavailable (count_unavailable).
      filters: JSON.stringify({ version: 2, mode: "AND", rows: [{ type: "limit_clicks", values: ["5"] }] }),
      weight: 100,
      position: 1,
    });
    const baseNow = 1_700_000_000_000;
    const inputAt = (now: number) => normalizeClickInput({ url: new URL("https://track.test/c/t"), now });
    try {
      expect(matchesNormalizedFlow(makeFlow("f1", "c1"), inputAt(baseNow), true, null, undefined, env)).toBe(false);
      expect(writeDataPoint).toHaveBeenCalledTimes(1);
      const point = writeDataPoint.mock.calls[0][0];
      expect(point.indexes[0]).toBe(FLOW_FILTER_TELEMETRY_INDEX);
      expect(point.indexes[1]).toBe("count_unavailable");
      expect(point.blobs).toEqual(["c1", "f1", "1"]);

      // Same campaign within the 60s window: no additional AE point (aligned with the warn gate).
      expect(matchesNormalizedFlow(makeFlow("f2", "c1"), inputAt(baseNow + 10_000), true, null, undefined, env)).toBe(
        false,
      );
      expect(writeDataPoint).toHaveBeenCalledTimes(1);

      // After 60s a new AE point is written.
      expect(matchesNormalizedFlow(makeFlow("f3", "c1"), inputAt(baseNow + 60_000), true, null, undefined, env)).toBe(
        false,
      );
      expect(writeDataPoint).toHaveBeenCalledTimes(2);
    } finally {
      resetFlowFilterUnavailableWarnCacheForTest();
    }
  });

  it("emits invalid_configuration AE point when a flow filter cannot be parsed", () => {
    resetFlowFilterUnavailableWarnCacheForTest();
    const writeDataPoint = vi.fn();
    const env = { CACHE_AE: { writeDataPoint } } as any;
    const flow: FlowConfig = {
      flowId: "f1",
      campaignId: "c9",
      offerId: "o1",
      landingId: null,
      isDefault: 0,
      state: "active",
      filters: "not-valid-json",
      weight: 100,
      position: 1,
    };
    try {
      expect(
        matchesNormalizedFlow(
          flow,
          normalizeClickInput({ url: new URL("https://track.test/c/t"), now: 0 }),
          true,
          null,
          undefined,
          env,
        ),
      ).toBe(false);
      expect(writeDataPoint).toHaveBeenCalledTimes(1);
      expect(writeDataPoint.mock.calls[0][0].indexes[1]).toBe("invalid_configuration");
    } finally {
      resetFlowFilterUnavailableWarnCacheForTest();
    }
  });

  it("#1746 PR 2.2a: splits invalid IP rule from invalid request IP", () => {
    const badRule = evaluateFlowFilters(
      {
        version: 2,
        mode: "AND",
        rows: [{ type: "ip", mode: "IS", values: ["10.0.0.1/99"], match: "exact", valueMode: "OR" }],
      },
      normalizeClickInput({ url: new URL("https://track.test/c/t"), ip: "203.0.113.5", now: 0 }),
    );
    expect(badRule.state).toBe("unavailable");
    expect(badRule.rows[0].reason).toBe("invalid_configuration");

    const badInput = evaluateFlowFilters(
      {
        version: 2,
        mode: "AND",
        rows: [{ type: "ip", mode: "IS", values: ["203.0.113.0/24"], match: "exact", valueMode: "OR" }],
      },
      normalizeClickInput({ url: new URL("https://track.test/c/t"), ip: "not-an-ip", now: 0 }),
    );
    expect(badInput.state).toBe("unavailable");
    expect(badInput.rows[0].reason).toBe("input_unavailable");
  });
});
