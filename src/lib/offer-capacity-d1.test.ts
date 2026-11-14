import type { D1Database } from "@cloudflare/workers-types";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { offerCapacityDay, readOfferCapacities, readOfferCapacity } from "./offer-capacity";

// Use workerd's D1 SQL limits; Node SQLite permits longer compound SELECTs.
const miniflarePackage: string = "miniflare";
const { Miniflare } = await import(miniflarePackage);
const now = Date.parse("2026-11-10T02:00:00.000Z");
const timezones = [null, "UTC", "America/New_York"];

describe("Offer capacity list queries in real D1", () => {
  let runtime: {
    ready: Promise<URL>;
    getD1Database(binding: string): Promise<D1Database>;
    dispose(): Promise<void>;
  };
  let DB: D1Database;
  let rows: Record<string, unknown>[];

  beforeAll(async () => {
    runtime = new Miniflare({
      workers: [
        {
          config: {
            name: "offer-capacity-d1-test",
            compatibilityDate: "2026-11-10",
            manifest: {
              mainModule: "index.js",
              modules: { "index.js": { type: "esm", contents: "export default {}" } },
            },
            env: { DB: { type: "d1", id: "offer-capacity-local" } },
          },
        },
      ],
    });
    await runtime.ready;
    DB = await runtime.getD1Database("DB");
    await DB.exec(
      "CREATE TABLE offers(id INTEGER PRIMARY KEY,url TEXT,status TEXT DEFAULT 'active',archived_at TEXT,conversion_cap_enabled INTEGER,daily_cap INTEGER,total_cap INTEGER,conversion_timezone TEXT,alternative_offer_id TEXT,redirect_type TEXT DEFAULT '302',network_id INTEGER); CREATE TABLE networks(id INTEGER PRIMARY KEY,name TEXT,status TEXT DEFAULT 'active',archived_at TEXT,offer_parameters TEXT); CREATE TABLE conversions(id TEXT PRIMARY KEY,offer_id TEXT,created_at TEXT,capacity_counted INTEGER)",
    );
    rows = Array.from({ length: 51 }, (_, index) => ({
      id: String(index + 1),
      conversion_timezone: timezones[index % timezones.length],
    }));
    await DB.batch(
      rows.map((row) =>
        DB.prepare(
          "INSERT INTO offers(id,url,conversion_cap_enabled,daily_cap,total_cap,conversion_timezone) VALUES(?, ?, 1, 2, 5, ?)",
        ).bind(row.id, `https://offer-${row.id}.example/`, row.conversion_timezone),
      ),
    );
    for (const row of rows.slice(0, 3)) {
      const window = offerCapacityDay(String(row.conversion_timezone || "UTC"), now);
      const events = [
        [new Date(Date.parse(window.since) - 1).toISOString(), 1],
        [window.since, 1],
        [new Date(Date.parse(window.until) - 1).toISOString(), 1],
        [window.until, 1],
        [window.since, 0],
      ];
      await DB.batch(
        events.map(([createdAt, counted], index) =>
          DB.prepare("INSERT INTO conversions(id,offer_id,created_at,capacity_counted) VALUES(?, ?, ?, ?)").bind(
            `conversion-${row.id}-${index}`,
            row.id,
            createdAt,
            counted,
          ),
        ),
      );
    }
    await DB.prepare(
      "INSERT INTO offers(id,url,conversion_cap_enabled,daily_cap,total_cap,conversion_timezone,archived_at) VALUES(52,'https://archived.example/',1,2,5,NULL,'2026-11-10')",
    ).run();
  }, 30_000);

  afterAll(async () => {
    await runtime?.dispose();
  });

  it.each([6, 25, 26, 51])("returns usable capacity for every Offer in a %i-row page", async (count) => {
    const selected = rows.slice(0, count);
    const capacities = await readOfferCapacities(DB, selected, now);
    expect(capacities.size).toBe(count);
    for (const row of selected) {
      const used = Number(row.id) <= 3 ? 2 : 0;
      expect(capacities.get(String(row.id))).toMatchObject({
        offerId: row.id,
        timezone: row.conversion_timezone || "UTC",
        enabled: true,
        exhausted: used === 2,
        day: { used, limit: 2, remaining: 2 - used },
        total: { used: used * 2, limit: 5, remaining: 5 - used * 2 },
      });
    }
    for (const row of [...selected.slice(0, 3), selected[selected.length - 1]]) {
      expect(capacities.get(String(row.id))).toEqual(await readOfferCapacity(DB, String(row.id), now));
    }
  });

  it("omits missing, archived, and timezone-changed Offers without inventing zero usage", async () => {
    const selected = [
      ...rows.slice(0, 6),
      { id: "52", conversion_timezone: null },
      { id: "999", conversion_timezone: null },
      { id: "7", conversion_timezone: "Asia/Shanghai" },
    ];
    const capacities = await readOfferCapacities(DB, selected, now);
    expect([...capacities.keys()].sort()).toEqual(["1", "2", "3", "4", "5", "6"]);
  });

  it("returns an empty map for an empty list", async () => {
    expect(await readOfferCapacities(DB, [], now)).toEqual(new Map());
  });

  it("fails closed for duplicate Offer IDs instead of multiplying conversion counts", async () => {
    await expect(readOfferCapacities(DB, [rows[0], rows[0]], now)).rejects.toThrow("Invalid Offer capacity target");
  });
});
