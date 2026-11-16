import { afterEach, describe, expect, it, vi } from "vitest";
import { followCampaignTransfers, validateCampaignTransferTarget } from "./campaign-transfer";
import { createTestD1 } from "./testing/sqlite-d1";

type Database = Awaited<ReturnType<typeof createTestD1>>;
let DB: Database | undefined;
afterEach(() => {
  DB?.close();
  DB = undefined;
  vi.unstubAllGlobals();
});

const root = Object.freeze({
  entryCampaignId: "1",
  clickId: "root-click",
  sourceId: "source-7",
  cost: 0.00002,
  macros: Object.freeze({ keyword: "original keyword", cost: "0.00002", sub_id_1: "source-tag" }),
});
const terminal = { kind: "terminal", value: "delivery" } as const;
const transfer = (targetCampaignId: string) => ({ kind: "transfer", targetCampaignId }) as const;

async function database() {
  DB = await createTestD1();
  for (let id = 1; id <= 10; id++) {
    await DB.prepare("INSERT INTO campaigns (id,name,state) VALUES (?,?,?)").bind(id, `Campaign ${id}`, "active").run();
  }
  return DB;
}

describe("Campaign transfer target validation", () => {
  it("reads the primary database and supplies a current full Campaign row", async () => {
    const db = await database();
    const session = { prepare: db.prepare.bind(db) };
    db.withSession = vi.fn(() => session);
    const result = await validateCampaignTransferTarget(db, "2", "1");
    expect(db.withSession).toHaveBeenCalledWith("first-unconstrained");
    expect(result).toMatchObject({
      ok: true,
      campaign: { id: 2, state: "active", archived_at: null, name: "Campaign 2" },
    });
  });

  it.each([null, "", "0", "-1", "01", "1.5", "1e2", "https://target.test", "1' OR 1=1"])(
    "rejects malformed targets before issuing SQL: %j",
    async (value) => {
      const prepare = vi.fn();
      expect(await validateCampaignTransferTarget({ prepare } as unknown as D1Database, value, "1")).toEqual({
        ok: false,
        reason: "invalid_target",
      });
      expect(prepare).not.toHaveBeenCalled();
    },
  );

  it("rejects self transfers before issuing SQL", async () => {
    const prepare = vi.fn();
    expect(await validateCampaignTransferTarget({ prepare } as unknown as D1Database, "1", "1")).toEqual({
      ok: false,
      reason: "self_transfer",
    });
    expect(prepare).not.toHaveBeenCalled();
  });

  it.each(["inactive", "archived", "missing"])("fails closed for %s targets", async (state) => {
    const db = await database();
    if (state === "inactive") await db.prepare("UPDATE campaigns SET state='inactive' WHERE id=2").run();
    if (state === "archived") await db.prepare("UPDATE campaigns SET archived_at='2026-11-10' WHERE id=2").run();
    expect(await validateCampaignTransferTarget(db, state === "missing" ? "99" : "2", "1")).toEqual({
      ok: false,
      reason: "target_unavailable",
    });
  });

  it("fails closed for primary session and D1 failures without exposing error details", async () => {
    const brokenSession = {
      withSession: () => {
        throw new Error("secret primary error");
      },
    };
    expect(await validateCampaignTransferTarget(brokenSession as unknown as D1Database, "2", "1")).toEqual({
      ok: false,
      reason: "storage_unavailable",
    });
    const brokenQuery = {
      prepare: () => {
        throw new Error("secret DB error");
      },
    };
    expect(await validateCampaignTransferTarget(brokenQuery as unknown as D1Database, "2", "1")).toEqual({
      ok: false,
      reason: "storage_unavailable",
    });
  });
});

describe("internal Campaign transfer traversal", () => {
  it("returns an initial terminal decision without querying or writing any resources", async () => {
    const prepare = vi.fn();
    const select = vi.fn();
    expect(
      await followCampaignTransfers({ prepare } as unknown as D1Database, { root, initialDecision: terminal }, select),
    ).toEqual({
      ok: true,
      root,
      entryCampaignId: "1",
      terminalCampaignId: "1",
      path: ["1"],
      hops: 0,
      value: "delivery",
    });
    expect(prepare).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it("selects the next Campaign internally and preserves original root, source, macros and cost", async () => {
    const db = await database();
    const fetch = vi.fn(() => {
      throw new Error("HTTP recursion forbidden");
    });
    vi.stubGlobal("fetch", fetch);
    const select = vi.fn(async (campaignId: string, context: typeof root, campaign: Record<string, unknown>) => {
      expect(context).toBe(root);
      expect(context).toEqual(root);
      expect(String(campaign.id)).toBe(campaignId);
      return campaignId === "2" ? transfer("3") : terminal;
    });
    const result = await followCampaignTransfers(db, { root, initialDecision: transfer("2") }, select);
    expect(result).toEqual({
      ok: true,
      root,
      entryCampaignId: "1",
      terminalCampaignId: "3",
      path: ["1", "2", "3"],
      hops: 2,
      value: "delivery",
    });
    expect(result.root).toBe(root);
    expect(select).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("allows eight transfers and rejects a ninth before selecting its target", async () => {
    const db = await database();
    const allowed = vi.fn(async (id: string) => (id === "9" ? terminal : transfer(String(Number(id) + 1))));
    const eight = await followCampaignTransfers(db, { root, initialDecision: transfer("2") }, allowed);
    expect(eight).toMatchObject({ ok: true, terminalCampaignId: "9", hops: 8 });
    expect(allowed).toHaveBeenCalledTimes(8);
    const looping = vi.fn(async (id: string) => transfer(String(Number(id) + 1)));
    const nine = await followCampaignTransfers(db, { root, initialDecision: transfer("2") }, looping);
    expect(nine).toMatchObject({ ok: false, reason: "hop_limit", path: ["1", "2", "3", "4", "5", "6", "7", "8", "9"] });
    expect(looping).toHaveBeenCalledTimes(8);
  });

  it.each(["self", "cycle"])("stops %s paths before calling another selector", async (kind) => {
    const db = await database();
    const select = vi.fn(async () => transfer(kind === "self" ? "2" : "1"));
    expect(await followCampaignTransfers(db, { root, initialDecision: transfer("2") }, select)).toMatchObject({
      ok: false,
      reason: kind === "self" ? "self_transfer" : "cycle",
      path: ["1", "2"],
    });
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("checks every next Campaign's live state and never invokes its selector when unavailable", async () => {
    const db = await database();
    await db.prepare("UPDATE campaigns SET state='inactive' WHERE id=3").run();
    const select = vi.fn(async () => transfer("3"));
    expect(await followCampaignTransfers(db, { root, initialDecision: transfer("2") }, select)).toMatchObject({
      ok: false,
      reason: "target_unavailable",
      path: ["1", "2"],
    });
    expect(select).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the primary session cannot start", async () => {
    const select = vi.fn();
    const db = {
      withSession: () => {
        throw new Error("private primary failure");
      },
    } as unknown as D1Database;
    expect(await followCampaignTransfers(db, { root, initialDecision: transfer("2") }, select)).toMatchObject({
      ok: false,
      reason: "storage_unavailable",
      path: ["1"],
    });
    expect(select).not.toHaveBeenCalled();
  });

  it.each(["throws", "null"])("fails closed when the Campaign selector %s", async (failure) => {
    const db = await database();
    const select = vi.fn(async () => {
      if (failure === "throws") throw new Error("secret selector failure");
      return null;
    });
    expect(await followCampaignTransfers(db, { root, initialDecision: transfer("2") }, select)).toMatchObject({
      ok: false,
      reason: "selection_unavailable",
      path: ["1", "2"],
    });
  });

  it("returns validation failures with the original entry and path", async () => {
    const select = vi.fn();
    const result = await followCampaignTransfers(
      { prepare: vi.fn() } as unknown as D1Database,
      { root, initialDecision: transfer("bad") },
      select,
    );
    expect(result).toEqual({ ok: false, reason: "invalid_target", root, entryCampaignId: "1", path: ["1"], hops: 0 });
    expect(select).not.toHaveBeenCalled();
  });
});
