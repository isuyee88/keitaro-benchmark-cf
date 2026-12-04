import { describe, expect, it } from "vitest";

import { num, parseCsv, pick, toObjects } from "./csv";
import { createGenericCsvConnector } from "./adapters/generic-csv";
import { dedupeConversions, planOfferSync } from "./plan";
import type { FetchContext } from "./types";

const ctx = (body: string, maxRows = 100): FetchContext => ({
  fetch: async () => ({ ok: true, status: 200, text: async () => body }),
  maxRows,
});

describe("connector/csv", () => {
  it("parses quoted fields, escaped quotes and CRLF", () => {
    const rows = parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n');
    expect(rows).toEqual([
      ["a", "b"],
      ["x,1", 'he said "hi"'],
    ]);
  });

  it("ignores blank lines and trailing newline", () => {
    expect(parseCsv("a,b\n\n1,2\n\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("maps header row to lowercased keys and trims", () => {
    const objs = toObjects([
      ["Name ", "URL"],
      ["Offer A", "https://a.example"],
    ]);
    expect(objs).toEqual([{ name: "Offer A", url: "https://a.example" }]);
  });

  it("falls back to positional keys when headerRow=false", () => {
    expect(toObjects([["x", "y"]], false)).toEqual([{ c0: "x", c1: "y" }]);
  });

  it("pick returns first non-empty alias; num parses money-ish input", () => {
    const row = { offer_name: "A", url: "" } as Record<string, string>;
    expect(pick(row, "name", "offer_name")).toBe("A");
    expect(num("1,234.5")).toBe(1234.5);
    expect(num("")).toBeUndefined();
  });
});

describe("connector/adapters/generic-csv", () => {
  it("maps offers with alias tolerance and drops rows missing name/url", async () => {
    const csv = [
      "offer_name,offer_url,state,payout,currency,offer_id",
      "Alpha,https://a.example/,paused,1.5,eur,o-1",
      "NoUrl,,,,,",
      "Beta,https://b.example/,weird,,,",
    ].join("\n");
    const offers = await createGenericCsvConnector().listOffers(
      { kind: "generic_csv", offersUrl: "https://net.example/offers.csv" },
      ctx(csv),
    );
    expect(offers).toHaveLength(2);
    expect(offers[0]).toEqual({
      name: "Alpha",
      url: "https://a.example/",
      status: "paused",
      payout: 1.5,
      currency: "EUR",
      networkOfferId: "o-1",
    });
    // 未知状态回落 active，且缺列不伪造 payout/currency
    expect(offers[1]).toEqual({ name: "Beta", url: "https://b.example/", status: "active" });
  });

  it("returns empty when url not configured (no throw)", async () => {
    await expect(createGenericCsvConnector().listOffers({ kind: "generic_csv" }, ctx(""))).resolves.toEqual([]);
  });

  it("maps conversions, drops rows without conversionId/clickId, and fills {from}/{to}", async () => {
    const csv = [
      "conversion_id,click_id,status,revenue,payout,currency",
      "c-1,clk-1,SALE,10,2,usd",
      ",clk-2,lead,1,0.1,usd",
      "c-3,,lead,1,0.1,usd",
    ].join("\n");
    let requested = "";
    const fetchCtx: FetchContext = {
      fetch: async (url) => {
        requested = url;
        return { ok: true, status: 200, text: async () => csv };
      },
      maxRows: 100,
    };
    const rows = await createGenericCsvConnector().listConversions(
      { kind: "generic_csv", conversionsUrl: "https://net.example/c.csv?from={from}&to={to}" },
      fetchCtx,
      { from: "2026-12-01", to: "2026-12-02" },
    );
    expect(requested).toBe("https://net.example/c.csv?from=2026-12-01&to=2026-12-02");
    expect(rows).toEqual([
      {
        conversionId: "c-1",
        clickId: "clk-1",
        status: "sale",
        revenue: 10,
        payout: 2,
        currency: "USD",
      },
    ]);
  });

  it("throws on non-ok HTTP so the route reports 502 instead of silently syncing nothing", async () => {
    const bad: FetchContext = {
      fetch: async () => ({ ok: false, status: 503, text: async () => "" }),
      maxRows: 10,
    };
    await expect(createGenericCsvConnector().listOffers({ kind: "generic_csv", offersUrl: "u" }, bad)).rejects.toThrow(
      /HTTP 503/,
    );
  });
});

describe("connector/plan", () => {
  const existing = [
    { name: "Same", url: "https://s/", status: "active", payout: 1, currency: "USD" },
    { name: "Changed", url: "https://old/", status: "active", payout: 1, currency: "USD" },
    { name: "LocalOnly", url: "https://l/", status: "active", payout: 1, currency: "USD" },
  ];

  it("splits create/update/unchanged and counts local-only without deleting", () => {
    const plan = planOfferSync(
      [
        { name: "Same", url: "https://s/", status: "active", payout: 1, currency: "USD" },
        { name: "Changed", url: "https://new/", status: "active" },
        { name: "New", url: "https://n/", status: "active" },
      ],
      existing,
    );
    expect(plan.unchanged.map((o) => o.name)).toEqual(["Same"]);
    expect(plan.update.map((o) => o.name)).toEqual(["Changed"]);
    expect(plan.create.map((o) => o.name)).toEqual(["New"]);
    expect(plan.staleLocalOnly).toBe(1);
  });

  it("dedupes repeated names inside one CSV (first wins)", () => {
    const plan = planOfferSync(
      [
        { name: "Dup", url: "https://1/", status: "active" },
        { name: "Dup", url: "https://2/", status: "active" },
      ],
      [],
    );
    expect(plan.create).toHaveLength(1);
    expect(plan.create[0].url).toBe("https://1/");
  });

  it("dedupeConversions drops包内重复 and counts missing-key rows separately", () => {
    const res = dedupeConversions([
      { conversionId: "a", clickId: "c1", status: "sale" },
      { conversionId: "a", clickId: "c1", status: "sale" },
      { conversionId: "", clickId: "c2", status: "lead" },
    ]);
    expect(res.unique).toHaveLength(1);
    expect(res.duplicates).toBe(1);
    expect(res.invalid).toBe(1);
  });
});
