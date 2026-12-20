import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createCt3 } from "../lib/ct3";
import { campaignSchema, flowSchema, sourceSchema } from "../lib/entities";
import { FLOW_CAP_TELEMETRY_INDEX, resetFlowCapTelemetryForTest } from "../lib/flow-cap-telemetry";
import { rollupFlowClickHour } from "../lib/flow-click-ledger";
import { createTestD1 } from "../lib/testing/sqlite-d1";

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
    reserve?: ReturnType<typeof vi.fn>;
    db?: D1Database;
    flowCreatedAt?: string;
    envOverrides?: Record<string, unknown>;
  } = {},
) {
  const DB = options.db ?? (await createTestD1());
  const campaign = options.campaign ?? {};
  await DB.batch([
    DB.prepare("INSERT INTO campaigns(id,name,state) VALUES(1,'Filter Campaign','active') ON CONFLICT(id) DO NOTHING"),
    DB.prepare(
      "UPDATE campaigns SET default_source_id=?,inbound_parameters=?,cost_auto=?,send_query_params=?,parameters=? WHERE id=1",
    ).bind(
      campaign.defaultSourceId ?? null,
      JSON.stringify(campaign.inboundAliases ?? {}),
      campaign.costAuto ? 1 : 0,
      campaign.sendQueryParams === false ? 0 : 1,
      JSON.stringify(campaign.parameters ?? []),
    ),
    DB.prepare("INSERT INTO flows(id,campaign_id,name) VALUES(1,'1','Filtered') ON CONFLICT(id) DO NOTHING"),
    DB.prepare("INSERT INTO flows(id,campaign_id,name) VALUES(2,'1','Default') ON CONFLICT(id) DO NOTHING"),
    DB.prepare(
      "UPDATE flows SET state='active',is_default=0,position=0,weight=100,filters=?,direct_url='https://matched.example/',created_at=? WHERE id=1",
    ).bind(filters, options.flowCreatedAt ?? new Date(Date.now()).toISOString()),
    DB.prepare(
      "UPDATE flows SET state='active',is_default=1,position=1,weight=100,direct_url='https://fallback.example/' WHERE id=2",
    ),
  ]);
  if (options.source)
    await DB.prepare(
      "INSERT INTO sources(id,name,status,inbound_parameters) VALUES(7,'Source',?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,inbound_parameters=excluded.inbound_parameters",
    )
      .bind(options.source.status ?? "active", JSON.stringify(options.source.inboundAliases ?? {}))
      .run();
  const flows = [
    {
      flowId: "1",
      campaignId: "1",
      state: "active",
      isDefault: 0,
      position: 0,
      weight: 100,
      createdAt: options.flowCreatedAt,
      filters,
      directUrl: "https://matched.example/",
    },
    {
      flowId: "2",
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
    DB,
    ENVIRONMENT: "preview",
    CLICK_TOKEN_SECRET: SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: "previous-test",
    DOMAIN_CONFIG_CACHE: kv,
    CLICK_AE: { writeDataPoint: write },
    UNIQUE_DO: {
      idFromName: vi.fn(),
      get: () => ({
        isUnique: async () => ({ isUnique: true }),
        ...(options.reserve ? { reserveFlowClick: options.reserve } : {}),
      }),
    },
    ...(options.sql ? { ANALYTICS_SQL: { query: options.sql } } : {}),
    ...options.envOverrides,
  };
  const token = await createCt3().sign(
    {
      clickId: "seed",
      campaignId: "1",
      offerId: "",
      flowId: "",
      landingId: "",
      variant: "v1",
      issuedAt: new Date(Date.now()).toISOString(),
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
  try {
    const response = await app.request(request, undefined, env);
    return { response, write, kv, host: new URL(response.headers.get("location") ?? "https://none.example").hostname };
  } finally {
    if (!options.db) (DB as Awaited<ReturnType<typeof createTestD1>>).close();
  }
}

beforeEach(() => vi.restoreAllMocks());
beforeEach(() => resetFlowCapTelemetryForTest());

describe("full Flow filters at the real click boundary", () => {
  it("uses trusted GEO, browser and edge IP inputs with v2 rows", async () => {
    const filters = config([row("region", ["US_NY"]), row("browser", ["safari"]), row("ip", ["203.0.113.0/24"])]);
    expect((await hit(filters)).host).toBe("matched.example");
    const rejected = await hit(filters, {
      cf: { country: "US", regionCode: "CA" },
      query: "region=US_NY&ip=203.0.113.17",
    });
    expect(rejected.host).toBe("fallback.example");
    expect(rejected.write.mock.calls[0][0].blobs[2]).toBe("2");
  });

  it("shares Campaign > Source > canonical > global inbound mapping with attribution and outbound macros", async () => {
    const filters = config([
      row("external_id", ["click-42"]),
      row("sub_id_10", ["tail"]),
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
          { name: "tail_out", value: "{sub_id_10}" },
        ],
      },
      source: {
        sourceId: "7",
        status: "active",
        inboundAliases: { keyword: ["source_kw"], external_id: ["partner"], sub_id_10: ["tail_param"] },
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

  it("blocks match=regex flows as unavailable when FLOW_REGEX_ENABLED is off at the real /c boundary", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const filters = config([row("keyword", ["^green-[0-9]+$"], { match: "regex" })]);
    expect((await hit(filters, { query: "keyword=green-42" })).host).toBe("matched.example");
    const killed = await hit(filters, {
      query: "keyword=green-42",
      envOverrides: { FLOW_REGEX_ENABLED: "off" },
    });
    expect(killed.host).toBe("fallback.example");
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "flow_filter_unavailable",
        flowId: "1",
        reasons: [expect.objectContaining({ type: "keyword", reason: "unsupported_pattern" })],
      }),
    );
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

  describe("receipt-backed lifetime limits at the click boundary", () => {
    const now = Date.parse("2026-11-10T01:23:45.000Z");
    const createdAt = "2026-11-08T23:15:00.000Z";
    const firstHour = Date.parse("2026-11-08T23:00:00.000Z");
    const cutoff = Date.parse("2026-11-10T01:00:00.000Z");
    // Completed history 89.25 + 6.5, plus the disjoint live tail 3.25 = lifetime 99.
    // The first hour is outside 24h, so rolling_24h is only 6.5 + 3.25 = 9.75.
    const live = { flowId: "1", per_hour: 3.25, rolling_24h: 9.75, tail: 3.25, all_time: 1 };
    let DB: Awaited<ReturnType<typeof createTestD1>>;

    beforeEach(async () => {
      vi.spyOn(Date, "now").mockReturnValue(now);
      DB = await createTestD1();
    });
    afterEach(() => DB.close());

    async function publishHistory(skipHour?: number) {
      for (let hour = firstHour; hour < cutoff; hour += 3_600_000) {
        if (hour === skipHour) continue;
        const clicks = hour === firstHour ? 89.25 : hour === cutoff - 3_600_000 ? 6.5 : 0;
        const data = clicks ? [{ flowId: "1", clicks }] : [];
        const result = await rollupFlowClickHour(
          {
            DB,
            ANALYTICS_SQL: {
              query: vi.fn().mockResolvedValue({
                data,
                rows: data.length,
                statistics: { elapsed_ms: 1, rows_read: 1, bytes_read: 1 },
              }),
            },
          },
          { resourceRole: "preview", campaignId: "1" },
          new Date(hour).toISOString(),
          { nowMs: now },
        );
        expect(result).toMatchObject({ ok: true });
      }
    }

    it("queries all three windows once with permanent history and automatic Analytics SQL sampling weights", async () => {
      await publishHistory();
      const sql = vi.fn().mockResolvedValue({ data: [live] });
      const options = { sql, db: DB, flowCreatedAt: createdAt };
      const filters = config([
        row("limit_clicks", ["4"], { window: "per_hour" }),
        row("limit_clicks", ["10"], { window: "rolling_24h" }),
        row("limit_clicks", ["100"], { window: "all_time" }),
      ]);
      expect((await hit(filters, options)).host).toBe("matched.example");
      expect(sql).toHaveBeenCalledOnce();
      const query = sql.mock.calls[0][0];
      expect(query.query).toContain('events.analyticsEngine."keitaro_click_events_preview"');
      expect(query.query).toContain("per_hour");
      expect(query.query).toContain("rolling_24h");
      expect(query.query).toContain("timestamp >= $tail");
      expect(query.query).not.toContain("AS all_time");
      expect(query.query).not.toContain("_sample_interval");
      expect(query.params.campaign).toBe("1");
      expect(Date.parse(query.params.until) - Date.parse(query.params.hour)).toBe(3_600_000);
      expect(Date.parse(query.params.until) - Date.parse(query.params.day)).toBe(86_400_000);
      expect(query.params.tail).toBe(new Date(cutoff).toISOString());

      // The retained AE all_time=1 is ignored: durable 95.75 + tail 3.25 reaches 99.
      sql.mockClear();
      expect((await hit(config([row("limit_clicks", ["99"], { window: "all_time" })]), options)).host).toBe(
        "fallback.example",
      );
      expect(sql).toHaveBeenCalledOnce();

      sql.mockClear().mockResolvedValue({ data: [{ ...live, per_hour: 4 }] });
      expect((await hit(filters, options)).host).toBe("fallback.example");
      expect(sql).toHaveBeenCalledOnce();

      sql.mockClear().mockResolvedValue({ data: [{ ...live, rolling_24h: 10 }] });
      expect((await hit(filters, options)).host).toBe("fallback.example");
      expect(sql).toHaveBeenCalledOnce();
    });

    it("enforces the cap atomically: a denied reservation falls through even when the AE count is stale", async () => {
      const sql = vi.fn().mockResolvedValue({ data: [{ ...live, per_hour: 0 }] });
      const filters = config([row("limit_clicks", ["4"], { window: "per_hour" })]);
      const reserve = vi.fn().mockResolvedValue({ admitted: false, count: 4 });
      expect((await hit(filters, { sql, db: DB, reserve })).host).toBe("fallback.example");
      expect(reserve).toHaveBeenCalledWith({ flowId: "1", caps: [{ window: "per_hour", limit: 4 }] });

      reserve.mockReset().mockResolvedValue({ admitted: true, count: 1 });
      expect((await hit(filters, { sql, db: DB, reserve })).host).toBe("matched.example");

      // Reservation unavailable: keep the AE decision instead of blocking the click.
      reserve.mockReset().mockRejectedValue(new Error("DO down"));
      expect((await hit(filters, { sql, db: DB, reserve })).host).toBe("matched.example");

      // Under OR the cap is one alternative, so no reservation is attempted.
      reserve.mockReset();
      const either = config([row("limit_clicks", ["4"], { window: "per_hour" }), row("country", ["US"])], "OR");
      expect((await hit(either, { sql, db: DB, reserve })).host).toBe("matched.example");
      expect(reserve).not.toHaveBeenCalled();
    });

    it("writes reserve_unavailable AE telemetry when DO reserveFlowClick throws without changing the AE decision", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const writeAe = vi.fn();
      const sql = vi.fn().mockResolvedValue({ data: [{ ...live, per_hour: 0 }] });
      const filters = config([row("limit_clicks", ["4"], { window: "per_hour" })]);
      const reserve = vi.fn().mockRejectedValue(new Error("DO down"));
      const result = await hit(filters, {
        sql,
        db: DB,
        reserve,
        envOverrides: { CACHE_AE: { writeDataPoint: writeAe } },
      });
      // Fallback unchanged: AE counters are available and under the cap, so the click still admits Flow 1.
      expect(result.host).toBe("matched.example");
      expect(reserve).toHaveBeenCalledOnce();
      const capPoints = writeAe.mock.calls
        .map(([point]) => point)
        .filter((point) => point?.indexes?.[0] === FLOW_CAP_TELEMETRY_INDEX);
      expect(capPoints).toHaveLength(1);
      expect(capPoints[0].indexes).toEqual([FLOW_CAP_TELEMETRY_INDEX, "reserve_unavailable"]);
      expect(capPoints[0].blobs).toEqual(["1", "1"]);
      expect(capPoints[0].doubles).toEqual([expect.any(Number)]);
    });

    it.each(["IS", "IS_NOT"])("keeps lifetime unavailable with a missing zero-hour receipt under %s", async (mode) => {
      await publishHistory(firstHour + 3_600_000);
      const sql = vi.fn().mockResolvedValue({ data: [live] });
      const filters = config([row("limit_clicks", ["100"], { mode, window: "all_time" })]);
      expect((await hit(filters, { sql, db: DB, flowCreatedAt: createdAt })).host).toBe("fallback.example");
      expect(sql).toHaveBeenCalledOnce();
    });

    it("allows a real OR match despite missing permanent coverage and rejects an unmatched alternative", async () => {
      await publishHistory(firstHour + 3_600_000);
      const sql = vi.fn().mockResolvedValue({ data: [live] });
      const options = { sql, db: DB, flowCreatedAt: createdAt };
      const limit = row("limit_clicks", ["100"], { window: "all_time" });
      expect((await hit(config([limit, row("country", ["US"])], "OR"), options)).host).toBe("matched.example");
      expect(sql).toHaveBeenCalledOnce();
      sql.mockClear();
      expect((await hit(config([limit, row("country", ["CA"])], "OR"), options)).host).toBe("fallback.example");
      expect(sql).toHaveBeenCalledOnce();
    });
  });

  it.each([undefined, { data: null }, { data: [{ flowId: "1", per_hour: -1, rolling_24h: 0, all_time: 0 }] }])(
    "fails closed for IS_NOT limit_clicks when counters are unavailable: %j",
    async (result) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const filters = config([row("limit_clicks", ["10"], { mode: "IS_NOT", window: "per_hour" })]);
      expect((await hit(filters, { sql: vi.fn().mockResolvedValue(result) })).host).toBe("fallback.example");
    },
  );

  it("admits IS limit_clicks flow when counters are unavailable (DO reserveFlowClick enforces hard cap)", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const filters = config([row("limit_clicks", ["10"], { mode: "IS", window: "per_hour" })]);
    const reserve = vi.fn().mockResolvedValue({ admitted: true, count: 1 });
    expect((await hit(filters, { sql: vi.fn().mockResolvedValue(undefined), reserve })).host).toBe("matched.example");
    expect(reserve).toHaveBeenCalledOnce();
  });

  it("does not misclassify OR limit_clicks as matched when AE counters are unavailable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const reserve = vi.fn().mockResolvedValue({ admitted: true, count: 1 });
    const sql = vi.fn().mockResolvedValue(undefined);
    // OR + limit_clicks + unmatched country(CA): limit_clicks must stay unavailable so flow falls back without DO reserve
    const unmatchedOr = config([row("limit_clicks", ["10"], { window: "per_hour" }), row("country", ["CA"])], "OR");
    expect((await hit(unmatchedOr, { sql, reserve })).host).toBe("fallback.example");
    expect(reserve).not.toHaveBeenCalled();

    // OR + limit_clicks + matched country(US): admitted by country branch, still without DO cap reservation
    const matchedOr = config([row("limit_clicks", ["10"], { window: "per_hour" }), row("country", ["US"])], "OR");
    expect((await hit(matchedOr, { sql, reserve })).host).toBe("matched.example");
    expect(reserve).not.toHaveBeenCalled();
  });

  it("fails closed for AND limit_clicks when AE counters are unavailable and DO reserveFlowClick throws", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const filters = config([row("limit_clicks", ["10"], { mode: "IS", window: "per_hour" })]);
    const reserve = vi.fn().mockRejectedValue(new Error("DO down"));
    expect((await hit(filters, { sql: vi.fn().mockResolvedValue(undefined), reserve })).host).toBe("fallback.example");
    expect(reserve).toHaveBeenCalledOnce();
  });

  it("writes reserve_unavailable AE telemetry when the degraded reserve failure falls back to the default Flow", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const writeAe = vi.fn();
    const filters = config([row("limit_clicks", ["10"], { mode: "IS", window: "per_hour" })]);
    const reserve = vi.fn().mockRejectedValue(new Error("DO down"));
    const result = await hit(filters, {
      sql: vi.fn().mockResolvedValue(undefined),
      reserve,
      envOverrides: { CACHE_AE: { writeDataPoint: writeAe } },
    });
    // Fallback unchanged: degraded counters + reserve failure keep the flow capped (fall back to default flow).
    expect(result.host).toBe("fallback.example");
    expect(reserve).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "flow_cap_unavailable", flowId: "1", error: "Error: DO down" }),
    );
    const capPoints = writeAe.mock.calls
      .map(([point]) => point)
      .filter((point) => point?.indexes?.[0] === FLOW_CAP_TELEMETRY_INDEX);
    expect(capPoints).toHaveLength(1);
    expect(capPoints[0].indexes).toEqual([FLOW_CAP_TELEMETRY_INDEX, "reserve_unavailable"]);
    expect(capPoints[0].blobs).toEqual(["1", "1"]);
  });

  it("#1746 PR 2.2b: fails closed on DO error when FLOW_CAP_FAIL_CLOSED is enabled", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const filters = config([row("limit_clicks", ["10"], { mode: "IS", window: "per_hour" })]);
    const reserve = vi.fn().mockRejectedValue(new Error("DO down"));
    const result = await hit(filters, {
      reserve,
      envOverrides: { FLOW_CAP_FAIL_CLOSED: "true" },
    });
    expect(result.host).toBe("fallback.example");
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "flow_cap_unavailable", flowId: "1", failClosed: true }),
    );
  });
});

describe("real request input matrix at the click boundary (issue #190)", () => {
  it("evaluates UA-derived device/OS/browser, GEO enrichment, referrer and headers from the real request", async () => {
    const filters = config([
      row("os", ["ios"]),
      row("device", ["mobile"]),
      row("device_model", ["iphone"]),
      row("os_version", ["17.0"]),
      row("browser", ["safari"]),
      row("browser_version", ["17.0"]),
      row("bot", ["false"]),
      row("city", ["new york"]),
      row("continent", ["NA"]),
      row("isp", ["test isp"]),
      row("asn", ["123"]),
      row("language", ["en"]),
      row("user_agent", ["iphone"], { match: "contains" }),
      row("x_requested_with", ["XMLHttpRequest"]),
      row("referrer", ["google"], { match: "contains" }),
      row("site", ["www.google.com"]),
      row("search_engine", ["google"]),
      row("empty_referrer", ["false"]),
    ]);
    expect(
      (
        await hit(filters, {
          headers: {
            Referer: "https://www.google.com/search?q=shoes",
            "Accept-Language": "en-US,en;q=0.9",
            "X-Requested-With": "XMLHttpRequest",
          },
        })
      ).host,
    ).toBe("matched.example");
  });

  it("lets a real UA/geo mismatch fall through instead of trusting forged query parameters", async () => {
    // OS differs -> no match even though the query pretends the trusted enrichment is a match.
    const filters = config([row("os", ["windows"]), row("region", ["US_NY"])]);
    const result = await hit(filters, {
      cf: { country: "US", regionCode: "NY" },
      query: "os=windows&region=US_NY&city=new+york&ip=8.8.8.8",
    });
    expect(result.host).toBe("fallback.example");
  });

  it("ignores query-forged IP/geo and trusts only the edge IP and CF enrichment", async () => {
    const filters = config([row("ip", ["203.0.113.0/24"]), row("region", ["US_NY"])]);
    // Query claims a spoofed IP and region; trusted edge IP (header) and CF region still choose the row.
    expect(
      (await hit(filters, { cf: { country: "US", regionCode: "NY" }, query: "ip=8.8.8.8&region=US_CA" })).host,
    ).toBe("matched.example");
    // Reverse: trusted CF region is CA but the query forges US_NY -> the forged value must not admit the row.
    expect(
      (await hit(filters, { cf: { country: "US", regionCode: "CA" }, query: "ip=203.0.113.17&region=US_NY" })).host,
    ).toBe("fallback.example");
  });
});

describe("Flow API and inbound alias schemas use the same contract", () => {
  it("accepts and preserves v2 rows and legacy known filters", () => {
    const filters = config([row("sub_id_10", ["x"]), row("region", ["US_NY"])]);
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
