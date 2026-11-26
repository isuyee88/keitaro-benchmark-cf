import { describe, expect, it } from "vitest";
import {
  FLOW_FILTER_CATALOG,
  FLOW_FILTER_VERSION,
  parseFlowFilters,
  parseInboundAliases,
  serializeFlowFilters,
} from "../../shared/flow-filters";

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
    { type: "keyword", values: ["a+"], match: "regex" },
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
