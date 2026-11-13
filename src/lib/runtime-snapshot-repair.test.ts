import { describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import { repairRuntimeSnapshots } from "./runtime-snapshot-repair";
import { syncNetworkOffers } from "./offer-config";
import type { Env } from "../types";

function fixture(db: D1Database) {
  const map = new Map<string, string>();
  const get = vi.fn(async (key: string, type?: string) => {
    const value = map.get(key) ?? null;
    return type === "json" && value !== null ? JSON.parse(value) : value;
  });
  const put = vi.fn(async (key: string, value: string) => {
    map.set(key, value);
  });
  const kv = {
    get,
    put,
    delete: async (key: string) => {
      map.delete(key);
    },
    list: async ({ prefix, limit, cursor }: { prefix: string; limit: number; cursor?: string }) => {
      const names = [...map.keys()].filter((key) => key.startsWith(prefix)).sort();
      const start = Number(cursor || 0);
      return {
        keys: names.slice(start, start + limit).map((name) => ({ name })),
        list_complete: start + limit >= names.length,
        cursor: String(start + limit),
      };
    },
  };
  return { env: { DB: db, DOMAIN_CONFIG_CACHE: kv, ENVIRONMENT: "test" } as unknown as Env, map, get, put };
}

describe("bounded runtime snapshot repair", () => {
  it("reconciles related Offers after the bounded immediate Network publication page", async () => {
    const db = await createTestD1();
    try {
      await db
        .prepare("INSERT INTO networks(id,name,offer_parameters) VALUES(1,'Affiliate',?)")
        .bind(JSON.stringify([{ name: "old", value: "{click_id}" }]))
        .run();
      for (let id = 1; id <= 12; id++) {
        await db
          .prepare("INSERT INTO offers(id,name,url,network_id) VALUES(?,?,?,1)")
          .bind(id, `Offer ${id}`, `https://offer-${id}.example`)
          .run();
      }
      const { env, map } = fixture(db);
      await repairRuntimeSnapshots(env, { kind: "offers", limit: 10 });
      await repairRuntimeSnapshots(env, { kind: "offers", cursor: "10", limit: 10 });
      await db
        .prepare("UPDATE networks SET offer_parameters=? WHERE id=1")
        .bind(JSON.stringify([{ name: "new", value: "{click_id}" }]))
        .run();
      await syncNetworkOffers(env.DOMAIN_CONFIG_CACHE, db, "1");
      expect(JSON.parse(map.get("offer:10")!).networkOfferParameters).toEqual([{ name: "new", value: "{click_id}" }]);
      expect(JSON.parse(map.get("offer:11")!).networkOfferParameters).toEqual([{ name: "old", value: "{click_id}" }]);
      expect(await repairRuntimeSnapshots(env, { kind: "offers", cursor: "10", limit: 10 })).toMatchObject({
        inspected: 2,
        repaired: 2,
        failed: 0,
      });
      expect(JSON.parse(map.get("offer:12")!).networkOfferParameters).toEqual([{ name: "new", value: "{click_id}" }]);
    } finally {
      db.close();
    }
  });

  it("upgrades old Offer snapshots with current Network parameters and clears archived Network parameters", async () => {
    const db = await createTestD1();
    try {
      db.exec(
        'INSERT INTO networks(id,name,offer_parameters) VALUES(1,\'Affiliate\',\'[{"name":"tid","value":"{click_id}"}]\')',
      );
      db.exec("INSERT INTO offers(id,name,url,network_id) VALUES(1,'Offer','https://offer.example',1)");
      const { env, map } = fixture(db);
      map.set(
        "offer:1",
        JSON.stringify({ offerId: "1", url: "https://offer.example", status: "active", redirectType: "302" }),
      );
      expect(await repairRuntimeSnapshots(env, { kind: "offers" })).toMatchObject({ repaired: 1, failed: 0 });
      expect(JSON.parse(map.get("offer:1")!).networkOfferParameters).toEqual([{ name: "tid", value: "{click_id}" }]);
      db.exec("UPDATE networks SET archived_at='2026-11-13' WHERE id=1");
      expect(await repairRuntimeSnapshots(env, { kind: "offers", cursor: "" })).toMatchObject({
        repaired: 1,
        failed: 0,
      });
      expect(JSON.parse(map.get("offer:1")!).networkOfferParameters).toEqual([]);
    } finally {
      db.close();
    }
  });
  it("rotates to other configuration types before finishing a large entity table", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO offers (id,name,url) VALUES (1,'one','https://a.example'),(2,'two','https://b.example')");
      const { env, map } = fixture(db);
      expect(await repairRuntimeSnapshots(env, { limit: 1 })).toMatchObject({ kind: "offers", cursor: "1" });
      expect(await repairRuntimeSnapshots(env, { limit: 1 })).toMatchObject({ kind: "campaigns" });
      expect(map.has("offer:2")).toBe(false);
      expect(await repairRuntimeSnapshots(env, { kind: "offers", limit: 1 })).toMatchObject({
        repaired: 1,
        cursor: "2",
      });
      expect(map.has("offer:2")).toBe(true);
    } finally {
      db.close();
    }
  });
  it("keeps walking later pages when one entry fails and leaves a durable retry marker", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO offers (id,name,url) VALUES (1,'one','https://a.example'),(2,'two','https://b.example')");
      const { env, map, put } = fixture(db);
      put.mockImplementation(async (key, value) => {
        if (key === "offer:1") throw new Error("entry failure");
        map.set(key, value);
      });
      const result = await repairRuntimeSnapshots(env, { kind: "offers", limit: 1 });
      expect(result).toMatchObject({ failed: 1, cursor: "1" });
      expect(map.has("runtime:repair:pending:offer:1")).toBe(true);
      expect(await repairRuntimeSnapshots(env, { kind: "offers", limit: 1 })).toMatchObject({ repaired: 1 });
      expect(map.has("offer:2")).toBe(true);
    } finally {
      db.close();
    }
  });
  it("repairs one page of missing offers and resumes without rewriting matching snapshots", async () => {
    const db = await createTestD1();
    try {
      db.exec(
        "INSERT INTO offers (id,name,url) VALUES (1,'one','https://a.example'),(2,'two','https://b.example'),(3,'three','https://c.example')",
      );
      const { env, map } = fixture(db);
      const matching = JSON.stringify({
        offerName: "one",
        offerValues: {},
        offerId: "1",
        url: "https://a.example",
        status: "active",
        redirectType: "302",
      });
      map.set("offer:1", matching);
      const first = await repairRuntimeSnapshots(env, { kind: "offers", limit: 2 });
      expect(first).toMatchObject({ inspected: 2, repaired: 1, failed: 0, cursor: "2" });
      expect(map.get("offer:1")).toBe(matching);
      expect(map.has("offer:3")).toBe(false);
      const next = await repairRuntimeSnapshots(env, { kind: "offers", cursor: first.cursor, limit: 2 });
      expect(next).toMatchObject({ inspected: 1, repaired: 1, cursor: "" });
      expect(JSON.parse(map.get("offer:3")!)).toMatchObject({ offerId: "3" });
    } finally {
      db.close();
    }
  });

  it("compensates a campaign archive that races the initial repair publication", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO campaigns (id,name) VALUES (1,'one')");
      const { env, map, put } = fixture(db);
      put.mockImplementation(async (key, value) => {
        if (key === "campaign:1" && JSON.parse(value).state === "active") {
          db.exec("UPDATE campaigns SET archived_at='2026-11-11' WHERE id=1");
        }
        map.set(key, value);
      });
      expect(await repairRuntimeSnapshots(env, { kind: "campaigns" })).toMatchObject({ repaired: 1, failed: 0 });
      expect(JSON.parse(map.get("campaign:1")!).state).toBe("archived");
    } finally {
      db.close();
    }
  });

  it("reports failed archive compensation and retains its page for retry", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO campaigns (id,name) VALUES (1,'one')");
      const { env, map, put } = fixture(db);
      put.mockImplementation(async (key, value) => {
        if (key === "campaign:1") {
          if (JSON.parse(value).state === "archived") throw new Error("KV unavailable");
          db.exec("UPDATE campaigns SET archived_at='2026-11-11' WHERE id=1");
        }
        map.set(key, value);
      });
      const result = await repairRuntimeSnapshots(env, { kind: "campaigns" });
      expect(result).toMatchObject({ failed: 1, repaired: 0, cursor: "" });
      expect(result.errors).toEqual([{ id: "1", code: "snapshot_repair_failed" }]);
      const status = JSON.parse(map.get("runtime:repair:v1:test")!);
      expect(status.lastResult.failed).toBe(1);
    } finally {
      db.close();
    }
  });

  it("rebuilds deleted campaign tombstones without reviving removed campaigns", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO campaigns (id,name) VALUES (1,'one'); DELETE FROM campaigns WHERE id=1");
      const { env, map } = fixture(db);
      const result = await repairRuntimeSnapshots(env, { kind: "campaign_tombstones" });
      expect(result).toMatchObject({ repaired: 1, failed: 0 });
      expect(JSON.parse(map.get("campaign:1")!).state).toBe("archived");
    } finally {
      db.close();
    }
  });

  it("retries a failed compensation even when saving the sweep status also fails", async () => {
    const db = await createTestD1();
    try {
      db.exec("INSERT INTO campaigns (id,name) VALUES (1,'one')");
      const { env, map, put } = fixture(db);
      put.mockImplementation(async (key, value) => {
        if (key === "runtime:repair:v1:test") throw new Error("status write failed");
        if (key === "campaign:1") {
          if (JSON.parse(value).state === "archived") throw new Error("compensation write failed");
          db.exec("UPDATE campaigns SET archived_at='2026-11-11' WHERE id=1");
        }
        map.set(key, value);
      });
      await expect(repairRuntimeSnapshots(env, { kind: "campaigns" })).rejects.toThrow();
      put.mockImplementation(async (key, value) => {
        map.set(key, value);
      });
      expect(await repairRuntimeSnapshots(env, { kind: "campaigns" })).toMatchObject({ repaired: 1, failed: 0 });
      expect(JSON.parse(map.get("campaign:1")!).state).toBe("archived");
    } finally {
      db.close();
    }
  });

  it("retries pending repairs even after the source entity has been permanently removed", async () => {
    const db = await createTestD1();
    try {
      const { env, map } = fixture(db);
      map.set("offer:1", '{"url":"https://deleted.example"}');
      map.set("runtime:repair:pending:offer:1", "1");
      expect(await repairRuntimeSnapshots(env, { kind: "pending" })).toMatchObject({ repaired: 1, failed: 0 });
      expect(map.has("offer:1")).toBe(false);
      expect(map.has("runtime:repair:pending:offer:1")).toBe(false);
    } finally {
      db.close();
    }
  });
});
