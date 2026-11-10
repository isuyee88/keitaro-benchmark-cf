import { beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { campaignSchema, flowSchema, sourceSchema } from "../lib/entities";

const SECRET = "filter-input-test";
const ua =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile Safari/604.1";
const config = (rows: unknown[], mode = "AND") => JSON.stringify({ version: 2, mode, rows });
const row = (type: string, values: string[], extra = {}) => ({ type, values, mode: "IS", valueMode: "OR", ...extra });

async function hit(
  filters: string,
  options: {
    query?: string;
    cf?: Record<string, unknown>;
    headers?: Record<string, string>;
    campaign?: Record<string, unknown>;
    source?: Record<string, unknown>;
    sql?: ReturnType<typeof vi.fn>;
  } = {},
) {
  const flows = [
    {
      flowId: "f-filter",
      campaignId: "1",
      state: "active",
      isDefault: 0,
      position: 0,
      weight: 100,
      filters,
      directUrl: "https://matched.example/",
    },
    {
      flowId: "f-default",
      campaignId: "1",
      state: "active",
      isDefault: 1,
      position: 1,
      weight: 100,
      filters: null,
      directUrl: "https://fallback.example/",
    },
  ];
  const write = vi.fn();
  const kv = {
    get: vi.fn(async (key: string) => {
      if (key === "campaign:1") return JSON.stringify({ campaignId: "1", state: "active", ...options.campaign });
      if (key === "flows:1") return JSON.stringify(flows);
      if (key === "source:7" && options.source) return JSON.stringify(options.source);
      return null;
    }),
  };
  const env = {
    ENVIRONMENT: "preview",
    CLICK_TOKEN_SECRET: SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: "previous-test",
    DOMAIN_CONFIG_CACHE: kv,
    CLICK_AE: { writeDataPoint: write },
    UNIQUE_DO: { idFromName: vi.fn(), get: () => ({ isUnique: async () => ({ isUnique: true }) }) },
    ...(options.sql ? { ANALYTICS_SQL: { query: options.sql } } : {}),
  };
  const token = await createCt3().sign(
    {
      clickId: "seed",
      campaignId: "1",
      offerId: "",
      flowId: "",
      landingId: "",
      variant: "v1",
      issuedAt: new Date().toISOString(),
    },
    SECRET,
  );
  const request = new Request(`https://tracker.example/c/${token}?${options.query ?? ""}`, {
    headers: { "user-agent": ua, "cf-connecting-ip": "203.0.113.17", ...options.headers },
  });
  Object.assign(request, {
    cf: options.cf ?? {
      country: "US",
      regionCode: "NY",
      city: "New York",
      continent: "NA",
      asn: 123,
      asOrganization: "Test ISP",
    },
  });
  const response = await app.request(request, undefined, env);
  return { response, write, kv, host: new URL(response.headers.get("location") ?? "https://none.example").hostname };
}

beforeEach(() => vi.restoreAllMocks());

describe("full Flow filters at the real click boundary", () => {
  it("uses trusted GEO, browser and edge IP inputs with v2 rows", async () => {
    const filters = config([row("region", ["US_NY"]), row("browser", ["safari"]), row("ip", ["203.0.113.0/24"])]);
    expect((await hit(filters)).host).toBe("matched.example");
    const rejected = await hit(filters, {
      cf: { country: "US", regionCode: "CA" },
      query: "region=US_NY&ip=203.0.113.17",
    });
    expect(rejected.host).toBe("fallback.example");
    expect(rejected.write.mock.calls[0][0].blobs[2]).toBe("f-default");
  });

  it("shares Campaign > Source > canonical > global inbound mapping with attribution and outbound macros", async () => {
    const filters = config([
      row("external_id", ["click-42"]),
      row("sub_id_30", ["tail"]),
      row("parameter", ["exact"], { parameter: "keyword" }),
    ]);
    const result = await hit(filters, {
      query: "kw=exact&keyword=wrong&source_kw=wrong&partner=click-42&tail_param=tail&price=2.5",
      campaign: {
        defaultSourceId: "7",
        inboundAliases: { keyword: ["kw"], cost: ["price"] },
        costAuto: true,
        sendQueryParams: false,
        parameters: [
          { name: "kw_out", value: "{keyword}" },
          { name: "tail_out", value: "{sub_id_30}" },
        ],
      },
      source: {
        sourceId: "7",
        status: "active",
        inboundAliases: { keyword: ["source_kw"], external_id: ["partner"], sub_id_30: ["tail_param"] },
      },
    });
    expect(result.host).toBe("matched.example");
    const target = new URL(result.response.headers.get("location")!);
    expect(target.searchParams.get("kw_out")).toBe("exact");
    expect(target.searchParams.get("tail_out")).toBe("tail");
    expect(result.write.mock.calls[0][0].doubles[1]).toBe(2.5);
  });

  it("applies duplicate rows and inner AND, safe mask and @empty", async () => {
    const filters = config([
      row("keyword", ["green*", "*shoe*"], { match: "mask", valueMode: "AND" }),
      row("keyword", ["red"], { mode: "IS_NOT" }),
      row("empty_referrer", ["true"]),
    ]);
    expect((await hit(filters, { query: "keyword=green-shoes" })).host).toBe("matched.example");
    expect((await hit(filters, { query: "keyword=green-hats" })).host).toBe("fallback.example");
    expect((await hit(config([row("creative_id", ["@empty"])]))).host).toBe("matched.example");
  });

  it.each(["{bad json", '{"custom_filter":["x"]}', config([row("country", ["US"], { mode: "IS_NOT" })])])(
    "does not admit unavailable or malformed conditions: %s",
    async (filters) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const result = await hit(filters, { cf: {} });
      expect(result.host).toBe("fallback.example");
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("filter-input-test");
    },
  );

  it("uses strong three-state OR so a real match wins over unavailable enrichment", async () => {
    expect((await hit(config([row("proxy", ["true"]), row("country", ["US"])], "OR"))).host).toBe("matched.example");
    expect((await hit(config([row("proxy", ["true"], { mode: "IS_NOT" }), row("country", ["CA"])], "OR"))).host).toBe(
      "fallback.example",
    );
  });

  it("queries all three click windows once, relying on Analytics SQL automatic sampling weights", async () => {
    const sql = vi
      .fn()
      .mockResolvedValue({ data: [{ flowId: "f-filter", per_hour: 3, rolling_24h: 10, all_time: 99 }] });
    const filters = config([
      row("limit_clicks", ["4"], { window: "per_hour" }),
      row("limit_clicks", ["100"], { window: "all_time" }),
    ]);
    expect((await hit(filters, { sql })).host).toBe("matched.example");
    expect(sql).toHaveBeenCalledTimes(1);
    const query = sql.mock.calls[0][0];
    expect(query.query).toContain('events.analyticsEngine."keitaro_click_events_preview"');
    expect(query.query).toContain("per_hour");
    expect(query.query).not.toContain("_sample_interval");
    expect(query.params.campaign).toBe("1");
    expect(Date.parse(query.params.until) - Date.parse(query.params.hour)).toBe(3_600_000);
    expect(Date.parse(query.params.until) - Date.parse(query.params.day)).toBe(86_400_000);
    sql.mockResolvedValue({ data: [{ flowId: "f-filter", per_hour: 4, rolling_24h: 10, all_time: 99 }] });
    expect((await hit(filters, { sql })).host).toBe("fallback.example");
  });

  it.each([undefined, { data: null }, { data: [{ flowId: "f-filter", per_hour: -1, rolling_24h: 0, all_time: 0 }] }])(
    "does not treat failed counters as zero: %j",
    async (result) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const filters = config([row("limit_clicks", ["10"], { mode: "IS_NOT", window: "per_hour" })]);
      expect((await hit(filters, { sql: vi.fn().mockResolvedValue(result) })).host).toBe("fallback.example");
    },
  );
});

describe("Flow API and inbound alias schemas use the same contract", () => {
  it("accepts and preserves v2 rows and legacy known filters", () => {
    const filters = config([row("sub_id_30", ["x"]), row("region", ["US_NY"])]);
    expect(flowSchema.safeParse({ name: "Flow", filters }).success).toBe(true);
    expect(flowSchema.parse({ name: "Flow", filters }).filters).toBe(filters);
    expect(flowSchema.safeParse({ name: "Flow", filters: '{"country":["US"]}' }).success).toBe(true);
  });
  it.each(['{"unknown":["x"]}', config([row("keyword", ["/a+/"])]), config([row("limit_clicks", ["0"])])])(
    "rejects unsupported or invalid filters at save: %s",
    (filters) => {
      expect(flowSchema.safeParse({ name: "Flow", filters }).success).toBe(false);
    },
  );
  it.each([campaignSchema, sourceSchema])("persists a separate validated inbound alias map", (schema) => {
    const inbound_parameters = '{"keyword":["kw"],"external_id":["partner"]}';
    expect(schema.parse({ name: "Mapped", inbound_parameters })).toMatchObject({ inbound_parameters });
    expect(schema.safeParse({ name: "Mapped", inbound_parameters: '{"keyword":["__proto__"]}' }).success).toBe(false);
    expect(schema.safeParse({ name: "Mapped", inbound_parameters: '{"unsupported":["q"]}' }).success).toBe(false);
  });
});
