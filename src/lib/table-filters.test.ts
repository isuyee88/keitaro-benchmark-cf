import { beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "./jwt";
import { createTestD1 } from "./testing/sqlite-d1";
import { parseFilterRules, type FilterOperator, type FilterRule } from "../../shared/table-filters";
import { clickFilterSql, conversionFilterSql, resolveClickNetworkFilters, FilterExpansionError } from "./table-filters";
import { conversionLogQuery } from "./conversion-log";

const SECRET = "test-admin-secret-0123456789abcdef";
let auth: { headers: { authorization: string } };
const since = "2026-11-01T00:00:00Z";
beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  auth = { headers: { authorization: `Bearer ${token}` } };
});

const rule = (field: string, operator: FilterOperator, ...values: string[]): FilterRule => ({
  field,
  operator,
  values,
});

describe("table filter validation", () => {
  it.each(["0", "-1", ".2", "3e2", "+0.5", "1E-3"])("accepts a finite numeric value: %s", (value) => {
    expect(parseFilterRules(JSON.stringify([rule("cost", "EQUALS", value)]), "clicks")[0].values).toEqual([value]);
    expect(clickFilterSql([rule("cost", "EQUALS", value)]).params.filter_0).toBe(Number(value));
  });

  it.each(["", "NaN", "Infinity", "1e400", "0x10", "3foo"])("rejects an invalid number: %s", (value) => {
    expect(() => parseFilterRules(JSON.stringify([rule("cost", "EQUALS", value)]), "clicks")).toThrow();
  });

  it.each(["{", "null", "{}", "[null]", "[[]]"])("rejects malformed filters: %s", (raw) => {
    expect(() => parseFilterRules(raw, "conversions")).toThrow();
  });

  it("enforces rule, per-list, total value, and payload limits", () => {
    const countries = Array.from({ length: 20 }, (_, i) => String(i));
    const one = rule("country", "EQUALS", "US");
    expect(() => parseFilterRules(JSON.stringify(Array(21).fill(one)), "clicks")).toThrow();
    expect(() => parseFilterRules(JSON.stringify([rule("country", "IN_LIST", ...countries, "21")]), "clicks")).toThrow(
      "1 to 20",
    );
    expect(() =>
      parseFilterRules(JSON.stringify(Array(4).fill(rule("country", "IN_LIST", ...countries))), "clicks"),
    ).toThrow("64");
    expect(() => parseFilterRules(" ".repeat(16385), "clicks")).toThrow();
    expect(() => parseFilterRules(JSON.stringify([rule("campaignId", "EQUALS", "a".repeat(129))]), "report")).toThrow();
  });

  it("trims values, retains zero/false and validates unknown properties/enums", () => {
    expect(parseFilterRules(undefined, "clicks")).toEqual([]);
    expect(parseFilterRules("[]", "clicks")).toEqual([]);
    expect(parseFilterRules(JSON.stringify([rule("isBot", "EQUALS", " 0 ")]), "clicks")).toEqual([
      rule("isBot", "EQUALS", "0"),
    ]);
    expect(() =>
      parseFilterRules(JSON.stringify([{ ...rule("cost", "EQUALS", "0"), sql: "evil" }]), "clicks"),
    ).toThrow();
    expect(() => parseFilterRules(JSON.stringify([rule("status", "EQUALS", "sale")]), "conversions")).toThrow();
    expect(() =>
      parseFilterRules(JSON.stringify([{ field: "cost", operator: "EQUALS", values: [0] }]), "clicks"),
    ).toThrow();
    expect(() => parseFilterRules(JSON.stringify([rule("country", "CONTAINS", "US")]), "report")).toThrow();
  });
});

describe("parameterized filter compilation", () => {
  it("binds injection-like text literally and keeps AE boolean storage types", () => {
    const attack = "x' OR 1=1 --%_";
    const query = clickFilterSql([
      rule("referrer", "CONTAINS", attack),
      rule("isBot", "EQUALS", "0"),
      rule("isUnique", "EQUALS", "0"),
    ]);
    expect(query.where.join(" ")).not.toContain(attack);
    expect(query.where[0]).toBe("position(blob11, $filter_0) > 0");
    expect(query.params).toEqual({ filter_0: attack, filter_1: "0", filter_2: 0 });
    expect(() => clickFilterSql([rule("__proto__", "EQUALS", "x")])).toThrow();
  });

  it("filters click request metadata by a JSON key/value token without interpolating input", () => {
    const attack = 'HKG" OR 1=1 --';
    const compiled = clickFilterSql([
      rule("ip", "EQUALS", "2001:db8::1"),
      rule("xRequestedWith", "EQUALS", attack),
      rule("asn", "EQUALS", "48266"),
    ]);
    expect(compiled.where).toEqual([
      "(position(blob19, $filter_0) > 0)",
      "(position(blob19, $filter_1) > 0)",
      "(position(blob19, $filter_2) > 0)",
    ]);
    expect(compiled.params).toEqual({
      filter_0: '"ip":"2001:db8::1"',
      filter_1: '"xRequestedWith":"HKG\\" OR 1=1 --"',
      filter_2: '"asn":"48266"',
    });
  });

  it.each([
    ["EQUALS", "="],
    ["NOT_EQUALS", "!="],
    ["GREATER_THAN", ">"],
    ["GREATER_OR_EQUAL", ">="],
    ["LESS_THAN", "<"],
    ["LESS_OR_EQUAL", "<="],
  ] as const)("compiles numeric operator %s", (operator, sql) => {
    const compiled = conversionFilterSql([rule("payout", operator, "3e2")]);
    expect(compiled.where[0]).toContain("c.payout " + sql + " ?");
    expect(compiled.params).toEqual([300]);
  });

  it("distinguishes unset text from zero numeric values", () => {
    expect(conversionFilterSql([rule("sourceId", "IS_NOT_SET")]).where).toEqual([
      "(c.source_id IS NULL OR c.source_id = '')",
    ]);
    expect(clickFilterSql([rule("cost", "IS_SET")]).where).toEqual(["double2 IS NOT NULL"]);
    expect(clickFilterSql([rule("cost", "IS_NOT_SET")]).where).toEqual(["double2 IS NULL"]);
  });

  it("includes NULL/empty text in negative matches and uses literal substring matching", async () => {
    const db = await createTestD1();
    try {
      for (const [index, source] of [null, "", "US", "GB", "%_"].entries()) {
        await db
          .prepare("INSERT INTO conversions (conversion_id,click_id,status,source_id,created_at) VALUES (?,?,?,?,?)")
          .bind(String(index), "click-" + index, "approved", source, "2026-11-02T00:00:00Z")
          .run();
      }
      const matching = async (filter: FilterRule) => {
        const query = conversionLogQuery({ sinceISO: since, limit: 50, filters: [filter] });
        return (
          await db
            .prepare(query.sql)
            .bind(...query.params)
            .all()
        )
          .results!.map((r: { conversionId: string }) => r.conversionId)
          .sort();
      };
      expect(await matching(rule("sourceId", "NOT_EQUALS", "US"))).toEqual(["0", "1", "3", "4"]);
      expect(await matching(rule("sourceId", "NOT_IN_LIST", "US", "GB"))).toEqual(["0", "1", "4"]);
      expect(await matching(rule("conversionId", "NOT_CONTAINS", "3"))).toEqual(["0", "1", "2", "4"]);
      expect(await matching(rule("sourceId", "IS_NOT_SET"))).toEqual(["0", "1"]);
      expect(await matching(rule("sourceId", "IS_SET"))).toEqual(["2", "3", "4"]);
    } finally {
      db.close();
    }
  });
});

describe("Affiliate Network filters", () => {
  it("resolves current offer membership consistently for D1 and Analytics Engine, including missing offers", async () => {
    const db = await createTestD1();
    try {
      for (const [index, network] of ["net-1", "net-2", null, ""].entries()) {
        await db
          .prepare("INSERT INTO offers (id,name,url,network_id) VALUES (?,?,?,?)")
          .bind(index + 1, "Offer " + index, "https://example.com/" + index, network)
          .run();
      }
      for (const offer of ["1", "2", "3", "4", "deleted", null]) {
        await db
          .prepare("INSERT INTO conversions (conversion_id,click_id,status,offer_id,created_at) VALUES (?,?,?,?,?)")
          .bind(String(offer), "click-" + offer, "approved", offer, "2026-11-02T00:00:00Z")
          .run();
      }
      const matching = async (filter: FilterRule) => {
        const query = conversionLogQuery({ sinceISO: since, limit: 50, filters: [filter] });
        return (
          await db
            .prepare(query.sql)
            .bind(...query.params)
            .all()
        )
          .results!.map((r: { conversionId: string }) => r.conversionId)
          .sort();
      };
      expect(await matching(rule("affiliateNetworkId", "EQUALS", "net-1"))).toEqual(["1"]);
      expect(await matching(rule("affiliateNetworkId", "NOT_EQUALS", "net-1"))).toEqual([
        "2",
        "3",
        "4",
        "deleted",
        "null",
      ]);
      expect(await matching(rule("affiliateNetworkId", "IN_LIST", "net-1", "net-2"))).toEqual(["1", "2"]);
      expect(await matching(rule("affiliateNetworkId", "NOT_IN_LIST", "net-1", "net-2"))).toEqual([
        "3",
        "4",
        "deleted",
        "null",
      ]);
      expect(await matching(rule("affiliateNetworkId", "IS_SET"))).toEqual(["1", "2"]);
      expect(await matching(rule("affiliateNetworkId", "IS_NOT_SET"))).toEqual(["3", "4", "deleted", "null"]);

      const filters = [rule("affiliateNetworkId", "NOT_EQUALS", "net-1")];
      const networks = await resolveClickNetworkFilters(db, filters);
      expect(networks).toEqual([{ ruleIndex: 0, offerIds: ["1"], exclude: true }]);
      expect(clickFilterSql(filters, networks)).toEqual({
        where: ["(blob2 IS NULL OR blob2 NOT IN ($filter_0))"],
        params: { filter_0: "1" },
      });
      for (const operator of ["EQUALS", "NOT_EQUALS"] as const) {
        const missing = [rule("affiliateNetworkId", operator, "missing")];
        expect(clickFilterSql(missing, await resolveClickNetworkFilters(db, missing)).where).toEqual([
          operator === "EQUALS" ? "1 = 0" : "1 = 1",
        ]);
      }
    } finally {
      db.close();
    }
  });

  it("rejects oversized network expansion instead of silently truncating matches", async () => {
    const all = vi.fn().mockResolvedValue({ results: Array.from({ length: 501 }, (_, i) => ({ id: String(i) })) });
    const db = {
      prepare: vi.fn().mockReturnValue({ bind: vi.fn().mockReturnValue({ all }) }),
    } as unknown as D1Database;
    await expect(resolveClickNetworkFilters(db, [rule("affiliateNetworkId", "EQUALS", "1")])).rejects.toBeInstanceOf(
      FilterExpansionError,
    );
    const query = vi.fn();
    const res = await app.request(endpoint("clicks", [rule("affiliateNetworkId", "EQUALS", "1")]), auth, {
      ADMIN_JWT_SECRET: SECRET,
      DB: db,
      ANALYTICS_SQL: { query },
    } as any);
    expect(res.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });
});
const endpoint = (scope: "clicks" | "conversions", filters: unknown, extra = "") =>
  `/api/admin/${scope}?since_iso=${since}&filters=${encodeURIComponent(JSON.stringify(filters))}${extra}`;

describe("table filter API contract", () => {
  it("retains conversion filters across the composite cursor and legacy constraints", async () => {
    const db = await createTestD1();
    try {
      for (const [id, revenue, campaign] of [
        ["first", 10, "camp"],
        ["second", 20, "camp"],
        ["excluded-value", 1, "camp"],
        ["excluded-campaign", 30, "other"],
      ] as const) {
        await db
          .prepare(
            "INSERT INTO conversions (conversion_id,click_id,campaign_id,status,revenue,created_at) VALUES (?,?,?,?,?,?)",
          )
          .bind(id, "click-" + id, campaign, "approved", revenue, "2026-11-02T00:00:00Z")
          .run();
      }
      const path = endpoint(
        "conversions",
        [rule("revenue", "GREATER_OR_EQUAL", "10")],
        "&campaign_id=camp&limit=1&until_iso=2026-11-03T00:00:00Z",
      );
      const env = { ADMIN_JWT_SECRET: SECRET, DB: db } as any;
      const response = await app.request(path, auth, env);
      expect(response.status).toBe(200);
      const first = (await response.json()) as any;
      expect(first.rows.map((row: any) => row.conversionId)).toEqual(["second"]);
      const secondResponse = await app.request(
        path + "&before=" + encodeURIComponent(first.next_before) + "&before_id=" + first.next_before_id,
        auth,
        env,
      );
      expect(secondResponse.status).toBe(200);
      const second = (await secondResponse.json()) as any;
      expect(second.rows.map((row: any) => row.conversionId)).toEqual(["first"]);
      expect(second.next_before).toBeNull();
    } finally {
      db.close();
    }
  });

  it.each(["clicks", "conversions"] as const)(
    "requires authentication and rejects malformed filters before storage: %s",
    async (scope) => {
      const query = vi.fn();
      const prepare = vi.fn();
      const env = { ADMIN_JWT_SECRET: SECRET, DB: { prepare }, ANALYTICS_SQL: { query } } as any;
      const url = `/api/admin/${scope}?since_iso=${since}&filters=%7B`;
      expect((await app.request(url, {}, env)).status).toBe(401);
      expect((await app.request(url, auth, env)).status).toBe(400);
      expect(query).not.toHaveBeenCalled();
      expect(prepare).not.toHaveBeenCalled();
    },
  );

  it("sends multiple click predicates as typed bound parameters before pagination", async () => {
    const query = vi.fn().mockResolvedValue({ data: [] });
    const rules = [
      { field: "browser", operator: "IN_LIST", values: ["Chrome", "Firefox"] },
      { field: "cost", operator: "GREATER_OR_EQUAL", values: ["0"] },
      { field: "isBot", operator: "EQUALS", values: ["0"] },
    ];
    const res = await app.request(endpoint("clicks", rules, "&until_iso=2026-11-03T00:00:00Z"), auth, {
      ADMIN_JWT_SECRET: SECRET,
      ANALYTICS_SQL: { query },
    } as any);
    expect(res.status).toBe(200);
    const request = query.mock.calls[0][0];
    expect(request.query).toContain("blob9 IN (");
    expect(request.query).toContain("double2 >= ");
    expect(request.query).toContain("timestamp < $until");
    expect(Object.values(request.params)).toEqual(expect.arrayContaining(["Chrome", "Firefox", 0, "0"]));
    expect(request.query).not.toContain("Chrome");
  });

  it.each([
    [{ field: "ip", operator: "CONTAINS", values: ["1.2.3.4"] }],
    [{ field: "country", operator: "GREATER_THAN", values: ["US"] }],
    [{ field: "cost", operator: "EQUALS", values: ["NaN"] }],
    [{ field: "country", operator: "IN_LIST", values: [] }],
    [{ field: "country", operator: "IS_SET", values: ["US"] }],
    [{ field: "isBot", operator: "EQUALS", values: ["maybe"] }],
    [{ field: "country", operator: "EQUALS", values: ["US", "GB"] }],
  ])("rejects invalid click rules before querying: %j", async (rule) => {
    const query = vi.fn().mockResolvedValue({ data: [] });
    const res = await app.request(endpoint("clicks", [rule]), auth, {
      ADMIN_JWT_SECRET: SECRET,
      ANALYTICS_SQL: { query },
    } as any);
    expect(res.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it.each(["not-a-date", "2026-11-05T00:00:00Z"])("rejects invalid/inverted click date ranges: %s", async (start) => {
    const query = vi.fn();
    const res = await app.request(`/api/admin/clicks?since_iso=${start}&until_iso=2026-11-03T00:00:00Z`, auth, {
      ADMIN_JWT_SECRET: SECRET,
      ANALYTICS_SQL: { query },
    } as any);
    expect(res.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  it("applies conversion amount, boolean, substring and entity filters in real SQLite", async () => {
    const db = await createTestD1();
    await db
      .prepare(
        "INSERT INTO conversions (conversion_id,click_id,campaign_id,status,conversion_type,revenue,payout,cost,currency,is_unique,created_at,status_raw) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind("match", "click-1", "camp-1", "approved", "sale", 12, 2, 0, "USD", 1, "2026-11-02T00:00:00Z", "100%_paid")
      .run();
    await db
      .prepare(
        "INSERT INTO conversions (conversion_id,click_id,campaign_id,status,conversion_type,revenue,payout,cost,currency,is_unique,created_at,status_raw) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind("other", "click-2", "camp-2", "approved", "sale", 4, 2, 0, "USD", 0, "2026-11-02T00:00:00Z", "100xxpaid")
      .run();
    const rules = [
      { field: "revenue", operator: "GREATER_THAN", values: ["10"] },
      { field: "isUnique", operator: "EQUALS", values: ["1"] },
      { field: "campaignId", operator: "IN_LIST", values: ["camp-1", "camp-3"] },
      { field: "statusRaw", operator: "CONTAINS", values: ["%_"] },
    ];
    const res = await app.request(endpoint("conversions", rules), auth, { ADMIN_JWT_SECRET: SECRET, DB: db } as any);
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).rows.map((r: any) => r.conversionId)).toEqual(["match"]);
    db.close();
  });
});

it.each([1, 2, 3, 4, 5])("filters Sub ID %i independently using its registered slot", (id) => {
  const filter = rule(`subId${id}`, "EQUALS", "sub-channel");
  expect(parseFilterRules(JSON.stringify([filter]), "clicks")).toEqual([filter]);
  expect(clickFilterSql([filter])).toEqual({
    where: [`blob${13 + id} = $filter_0`],
    params: { filter_0: "sub-channel" },
  });
});
