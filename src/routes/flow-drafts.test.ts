import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { createCt3 } from "../lib/ct3";
import { syncCampaignFlows } from "../lib/flow-config";

describe("independent Flow drafts (#242)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const put = vi.fn();
  const del = vi.fn();
  beforeEach(async () => {
    DB = await createTestD1();
    vi.clearAllMocks();
    DB.raw.exec("INSERT INTO offers (id,name,url) VALUES (1,'O1','https://offer.test'),(2,'O2','https://offer2.test')");
    DB.raw.exec("INSERT INTO landings (id,name) VALUES (1,'L1'),(2,'L2')");
    DB.raw.exec("INSERT INTO campaigns (id,name,default_offer_id) VALUES (1,'C1','1'),(2,'C2',NULL)");
  });
  afterEach(() => DB.close());
  const call = (method: string, path: string, body?: unknown, db = DB) =>
    adminRequest(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { DB: db, DOMAIN_CONFIG_CACHE: { put, delete: del } },
    );
  const draft = (over: Record<string, unknown> = {}) => ({
    name: "Draft",
    campaign_id: "1",
    state: "inactive",
    landing_offer_mode: "independent",
    landing_pool: [
      { landing_id: "1", weight: 60, position: 0 },
      { landing_id: "2", weight: 40, position: 1 },
    ],
    offer_pool: [
      { offer_id: "1", weight: 75, position: 0 },
      { offer_id: "2", weight: 25, position: 1 },
    ],
    ...over,
  });
  async function create(over: Record<string, unknown> = {}) {
    const response = await call("POST", "/api/admin/flows", draft(over));
    expect(response.status).toBe(201);
    const { row } = (await response.json()) as { row: Record<string, any> };
    expect(row.landing_offer_mode).toBe("independent");
    return row;
  }
  const get = async (id: string) =>
    ((await (await call("GET", `/api/admin/flows/${id}`)).json()) as { row: Record<string, any> }).row;

  it("roundtrips two ordered pools, generates revision and publishes a complete snapshot", async () => {
    const row = await create();
    expect(row.schema_revision).toMatch(/^[\da-f-]{36}$/);
    const detail = await get(row.id);
    expect(detail).toMatchObject({ ...draft(), schema_rows: [] });
    const snapshot = JSON.parse(put.mock.calls.find((c) => c[0] === "flows:1")![1]);
    expect(snapshot[0]).toMatchObject({
      landingOfferMode: "independent",
      schemaRevision: row.schema_revision,
      landingPool: [
        { landingId: "1", weight: 60, position: 0 },
        { landingId: "2", weight: 40, position: 1 },
      ],
      offerPool: [
        { offerId: "1", weight: 75, position: 0 },
        { offerId: "2", weight: 25, position: 1 },
      ],
    });
  });
  it("rejects newly enabled unsupported UA rules, preserves unchanged legacy rules and publishes a corrected rule", async () => {
    const rule = (pattern: string) => JSON.stringify([{ pattern, enabled: true, comment: "fixture" }]);
    const row = await create();
    const path = `/api/admin/flows/${row.id}`;
    const legacy = rule("[a-z]+");
    const change = (pattern: string) => ({ schema_revision: row.schema_revision, custom_bot_ua_patterns: pattern });
    const rejected = await call("PUT", path, change(legacy));
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ issues: [{ path: "custom_bot_ua_patterns" }] });
    await DB.prepare("UPDATE flows SET custom_bot_ua_patterns=? WHERE id=?").bind(legacy, row.id).run();
    expect((await call("PUT", path, { ...change(legacy), name: "Renamed" })).status).toBe(200);
    expect((await get(row.id)).custom_bot_ua_patterns).toBe(legacy);
    const corrected = rule("^qa-runner|testagent/");
    expect((await call("PUT", path, change(corrected))).status).toBe(200);
    expect((await get(row.id)).custom_bot_ua_patterns).toBe(corrected);
    const snapshots = put.mock.calls.filter(([key]) => key === "flows:1");
    expect(JSON.parse(snapshots.at(-1)![1])[0].customBotUaPatterns).toBe(corrected);
  });

  it("preserves omitted mode/pools/revision on rename; clears [] and changes revision", async () => {
    const row = await create();
    expect(
      (await call("PUT", `/api/admin/flows/${row.id}`, { name: "Renamed", schema_revision: row.schema_revision }))
        .status,
    ).toBe(200);
    const renamed = await get(row.id);
    expect(renamed.schema_revision).toBe(row.schema_revision);
    expect(renamed.landing_pool).toEqual(draft().landing_pool);
    expect(renamed.state).toBe("inactive");
    expect(
      (await call("PUT", `/api/admin/flows/${row.id}`, { schema_revision: row.schema_revision, landing_pool: [] }))
        .status,
    ).toBe(200);
    const cleared = await get(row.id);
    expect(cleared.landing_pool).toEqual([]);
    expect(cleared.offer_pool).toEqual(draft().offer_pool);
    expect(cleared.schema_revision).not.toBe(row.schema_revision);
  });
  it("rejects unaware clients and stale revisions without modifying parent or pools", async () => {
    const row = await create();
    for (const body of [{ name: "Old client" }, { schema_revision: "stale", offer_pool: [] }]) {
      expect((await call("PUT", `/api/admin/flows/${row.id}`, body)).status).toBe(409);
      expect((await get(row.id)).schema_revision).toBe(row.schema_revision);
    }
  });
  it.each([
    { state: "active" },
    { landing_offer_mode: "unknown" },
    { offer_id: "1" },
    { landing_id: "1" },
    { rows: [{ offer_id: "1" }] },
    { direct_url: "https://target.test" },
    { action_type: "show_404" },
    { offer_pool: null },
    { offer_pool: [{}] },
    { offer_pool: [{ offer_id: "999" }] },
    { offer_pool: [{ offer_id: "1", weight: -1 }] },
    { offer_pool: [{ offer_id: "1", weight: 10001 }] },
    { offer_pool: [{ offer_id: "1", weight: 0.5 }] },
    { landing_pool: [{ landing_id: "1", position: -1 }] },
    { offer_pool: [{ offer_id: "1" }, { offer_id: "1" }] },
    { landing_pool: [{ landing_id: 1 }] },
    { offer_pool: Array.from({ length: 51 }, () => ({ offer_id: "1" })) },
    { schema_revision: "copied-revision" },
  ])("rejects invalid or executable draft before writing: %j", async (over) => {
    const response = await call("POST", "/api/admin/flows", draft(over));
    expect(response.status).toBe(400);
    expect(DB.raw.prepare("SELECT id FROM flows").all()).toEqual([]);
    expect(put).not.toHaveBeenCalled();
  });
  it("rejects archived targets while allowing paused targets in an inactive draft", async () => {
    DB.raw.exec("UPDATE offers SET status='paused' WHERE id=1");
    const row = await create();
    DB.raw.exec("UPDATE offers SET archived_at='2026-11-01' WHERE id=2");
    expect(
      (
        await call("PUT", `/api/admin/flows/${row.id}`, {
          schema_revision: row.schema_revision,
          offer_pool: [{ offer_id: "2" }],
        })
      ).status,
    ).toBe(400);
    expect((await get(row.id)).offer_pool).toEqual(draft().offer_pool);
  });
  it("requires explicit clearing to switch modes; legacy paired rows remain paired", async () => {
    const response = await call("POST", "/api/admin/flows", {
      name: "Paired",
      campaign_id: "1",
      offer_id: "1",
      rows: [
        { landing_id: "1", offer_id: "1", weight: 60 },
        { landing_id: "2", offer_id: "2", weight: 40 },
      ],
    });
    const { row } = (await response.json()) as { row: Record<string, any> };
    expect(row.landing_offer_mode).toBe("paired");
    expect(
      (await call("PUT", `/api/admin/flows/${row.id}`, draft({ schema_revision: row.schema_revision }))).status,
    ).toBe(400);
    expect(
      (await call("PUT", `/api/admin/flows/${row.id}`, draft({ rows: [], offer_id: null, landing_id: null }))).status,
    ).toBe(409);
    const switched = await call(
      "PUT",
      `/api/admin/flows/${row.id}`,
      draft({ schema_revision: row.schema_revision, rows: [], offer_id: null, landing_id: null }),
    );
    expect(switched.status).toBe(200);
    const independent = await get(row.id);
    expect(independent.schema_rows).toEqual([]);
    expect(
      (
        await call("PUT", `/api/admin/flows/${row.id}`, {
          schema_revision: independent.schema_revision,
          landing_offer_mode: "paired",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call("PUT", `/api/admin/flows/${row.id}`, {
          schema_revision: independent.schema_revision,
          landing_offer_mode: "paired",
          landing_pool: [],
          offer_pool: [],
          rows: [{ weight: 100 }],
        })
      ).status,
    ).toBe(200);
  });
  it("rolls back all parent/child changes if one pool insert fails", async () => {
    const row = await create();
    DB.raw.exec(
      "CREATE TRIGGER fail_offer_pool BEFORE INSERT ON flow_offer_pool WHEN NEW.weight=13 BEGIN SELECT RAISE(ABORT,'pool failure'); END",
    );
    expect(
      (
        await call("PUT", `/api/admin/flows/${row.id}`, {
          name: "Wrong",
          schema_revision: row.schema_revision,
          landing_pool: [],
          offer_pool: [{ offer_id: "1", weight: 13 }],
        })
      ).status,
    ).toBe(500);
    expect(await get(row.id)).toMatchObject({
      name: "Draft",
      schema_revision: row.schema_revision,
      landing_pool: draft().landing_pool,
      offer_pool: draft().offer_pool,
    });
  });
  it("binds every child mutation to the successful CAS, leaving the concurrent winner intact", async () => {
    const row = await create();
    const batch = DB.batch.bind(DB);
    let unblock!: () => void;
    let parked!: () => void;
    const blocked = new Promise<void>((resolve) => {
      unblock = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      parked = resolve;
    });
    let intercept = true;
    DB.batch = async (statements: unknown[]) => {
      if (intercept && statements.some((s: any) => s.sql?.startsWith("UPDATE flows"))) {
        intercept = false;
        parked();
        await blocked;
      }
      return batch(statements);
    };
    const loser = call("PUT", `/api/admin/flows/${row.id}`, {
      schema_revision: row.schema_revision,
      landing_pool: [],
      offer_pool: [{ offer_id: "1", weight: 20 }],
    });
    await ready;
    const winner = await call("PUT", `/api/admin/flows/${row.id}`, {
      schema_revision: row.schema_revision,
      landing_pool: [{ landing_id: "2", weight: 10 }],
      offer_pool: [{ offer_id: "2", weight: 80 }],
    });
    expect(winner.status).toBe(200);
    unblock();
    expect((await loser).status).toBe(409);
    expect(await get(row.id)).toMatchObject({
      landing_pool: [{ landing_id: "2", weight: 10, position: 0 }],
      offer_pool: [{ offer_id: "2", weight: 80, position: 0 }],
    });
  });
  it("reads parent revision and all child collections together in the snapshot batch", async () => {
    await create();
    const batch = vi.fn(DB.batch.bind(DB));
    await syncCampaignFlows({ put, delete: del } as never, { ...DB, batch }, "1");
    expect(batch).toHaveBeenCalledTimes(1);
    // Campaign fallback is part of the same routing snapshot as parent and children.
    expect(batch.mock.calls[0][0]).toHaveLength(6);
  });
  it("keeps unassigned Flow pools on archive/restore and removes them on permanent purge", async () => {
    const row = await create({ campaign_id: null });
    expect((await get(row.id)).campaign_ids).toEqual([]);
    expect((await call("DELETE", `/api/admin/flows/${row.id}`)).status).toBe(200);
    expect(
      (
        await call("PUT", `/api/admin/flows/${row.id}`, {
          name: "No",
          schema_revision: row.schema_revision,
          landing_pool: [],
        })
      ).status,
    ).toBe(404);
    expect((await call("POST", `/api/admin/archive/flows/${row.id}/restore`)).status).toBe(200);
    expect((await get(row.id)).landing_pool).toEqual(draft().landing_pool);
    expect((await call("DELETE", `/api/admin/flows/${row.id}`)).status).toBe(200);
    expect((await call("DELETE", `/api/admin/archive/flows/${row.id}`)).status).toBe(200);
    for (const table of ["flow_schema_rows", "flow_landing_pool", "flow_offer_pool"])
      expect(DB.raw.prepare(`SELECT id FROM ${table} WHERE flow_id=?`).all(row.id)).toEqual([]);
  });
  it("does not publish partial KV if either independent pool read fails", async () => {
    await create();
    put.mockClear();
    del.mockClear();
    const prepare = DB.prepare.bind(DB);
    const db = {
      ...DB,
      prepare: (sql: string) => {
        if (sql.includes("FROM flow_offer_pool")) throw new Error("pool read failed");
        return prepare(sql);
      },
    };
    await expect(syncCampaignFlows({ put, delete: del } as never, db, "1")).rejects.toThrow("pool read failed");
    expect(put).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });
  it("refuses inactive independent signing even with an explicit/default Offer", async () => {
    const row = await create();
    for (const offerId of [undefined, "1"]) {
      expect(
        (await call("POST", "/api/admin/tracking-links", { campaignId: "1", flowId: row.id, offerId })).status,
      ).toBe(404);
    }
  });
  it.each(["inactive", "active"])(
    "does not execute or fall back from an explicit %s independent KV Flow",
    async (state) => {
      const secret = "flow-drafts-click-secret";
      const token = await createCt3().sign(
        {
          clickId: "seed",
          campaignId: "1",
          flowId: "7",
          offerId: "1",
          landingId: "",
          variant: "",
          issuedAt: new Date().toISOString(),
        },
        secret,
      );
      const writeDataPoint = vi.fn();
      const isUnique = vi.fn(async () => ({ isUnique: true }));
      const response = await app.request(`/c/${token}`, {}, {
        CLICK_TOKEN_SECRET: secret,
        CLICK_TOKEN_SECRET_PREVIOUS: "",
        CLICK_AE: { writeDataPoint },
        DOMAIN_CONFIG_CACHE: {
          get: async (key: string) =>
            key === "flows:1"
              ? JSON.stringify([
                  {
                    flowId: "7",
                    campaignId: "1",
                    landingOfferMode: "independent",
                    state,
                    isDefault: 0,
                    weight: 100,
                    position: 0,
                  },
                ])
              : key === "offer:1"
                ? JSON.stringify({ offerId: "1", url: "https://offer.test" })
                : null,
        },
        UNIQUE_DO: { idFromName: () => "1", get: () => ({ isUnique }) },
      } as never);
      expect(response.status).toBe(404);
      expect(writeDataPoint).not.toHaveBeenCalled();
      expect(isUnique).not.toHaveBeenCalled();
    },
  );

  it.each(["offers", "landings"])("rejects %s targets whose own lifecycle state is archived", async (table) => {
    DB.raw.exec(`UPDATE ${table} SET ${table === "offers" ? "status" : "state"}='archived' WHERE id=1`);
    expect((await call("POST", "/api/admin/flows", draft())).status).toBe(400);
    expect(DB.raw.prepare("SELECT id FROM flows").all()).toEqual([]);
  });

  it("rolls back a create if a target is archived after preflight", async () => {
    const batch = DB.batch.bind(DB);
    DB.batch = async (statements: unknown[]) => {
      if (statements.some((s: any) => s.sql?.startsWith("INSERT INTO flows"))) {
        DB.raw.exec("UPDATE offers SET status='archived' WHERE id=1");
      }
      return batch(statements);
    };
    expect((await call("POST", "/api/admin/flows", draft())).status).toBe(409);
    for (const table of ["flows", "flow_schema_rows", "flow_landing_pool", "flow_offer_pool"]) {
      expect(DB.raw.prepare(`SELECT id FROM ${table}`).all()).toEqual([]);
    }
    expect(put).not.toHaveBeenCalled();
  });

  it("rolls back a failed create without attaching its pools to another Flow", async () => {
    const first = await create({ name: "First" });
    DB.raw.exec(
      "CREATE TRIGGER fail_offer_pool BEFORE INSERT ON flow_offer_pool WHEN NEW.weight=13 BEGIN SELECT RAISE(ABORT,'pool failure'); END",
    );
    expect(
      (await call("POST", "/api/admin/flows", draft({ name: "Failed", offer_pool: [{ offer_id: "1", weight: 13 }] })))
        .status,
    ).toBe(500);
    const second = await create({ name: "Second", landing_pool: [{ landing_id: "2", weight: 0 }], offer_pool: [] });
    expect(second.id).not.toBe(first.id);
    expect((await get(first.id)).offer_pool).toEqual(draft().offer_pool);
    expect((await get(second.id)).landing_pool).toEqual([{ landing_id: "2", weight: 0, position: 0 }]);
    expect(DB.raw.prepare("SELECT name FROM flows ORDER BY id").all()).toEqual([{ name: "First" }, { name: "Second" }]);
  });

  it("rejects activation, malformed updates and missing parents without modifying pools", async () => {
    const row = await create();
    for (const body of [{ state: "active" }, { offer_pool: [{ offer_id: "1", extra: true }] }]) {
      expect(
        (await call("PUT", `/api/admin/flows/${row.id}`, { schema_revision: row.schema_revision, ...body })).status,
      ).toBe(400);
      expect(await get(row.id)).toMatchObject({
        schema_revision: row.schema_revision,
        landing_pool: draft().landing_pool,
        offer_pool: draft().offer_pool,
      });
    }
    expect((await call("PUT", "/api/admin/flows/999", draft())).status).toBe(404);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM flow_landing_pool").get()).toEqual({ n: 2 });
  });

  it("changes revision for selection/schema/Campaign and refreshes both Campaign snapshots", async () => {
    let row = await create();
    for (const update of [{ offer_selection: "after_click" }, { schema_type: "preload" }, { campaign_id: "2" }]) {
      const response = await call("PUT", `/api/admin/flows/${row.id}`, {
        schema_revision: row.schema_revision,
        ...update,
      });
      expect(response.status).toBe(200);
      const next = await get(row.id);
      expect(next.schema_revision).not.toBe(row.schema_revision);
      expect(next.landing_pool).toEqual(draft().landing_pool);
      row = next;
    }
    expect(del).toHaveBeenCalledWith("flows:1");
    const flow2Put = put.mock.calls.find((c) => c[0] === "flows:2")!;
    expect(flow2Put[0]).toBe("flows:2");
    expect(JSON.parse(flow2Put[1])[0].schemaRevision).toBe(row.schema_revision);
  });

  it("returns complete detail using one parent and children batch", async () => {
    const row = await create();
    const batch = vi.fn(DB.batch.bind(DB));
    DB.batch = batch;
    expect((await get(row.id)).offer_pool).toEqual(draft().offer_pool);
    expect(batch).toHaveBeenCalledTimes(1);
    expect(batch.mock.calls[0][0]).toHaveLength(4);
  });

  it.each(["bulk", "retention"])("removes all Flow children during %s purge", async (kind) => {
    const row = await create({ campaign_id: null });
    expect((await get(row.id)).campaign_ids).toEqual([]);
    DB.raw.prepare("INSERT INTO flow_schema_rows (flow_id,landing_id,offer_id) VALUES (?,?,?)").run(row.id, "1", "1");
    expect((await call("DELETE", `/api/admin/flows/${row.id}`)).status).toBe(200);
    if (kind === "retention") {
      DB.raw.prepare("UPDATE flows SET archived_at=? WHERE id=?").run("2000-01-01T00:00:00Z", row.id);
      expect((await call("POST", "/api/admin/archive/purge-expired")).status).toBe(200);
    } else {
      expect((await call("DELETE", "/api/admin/archive")).status).toBe(200);
    }
    for (const table of ["flows", "flow_schema_rows", "flow_landing_pool", "flow_offer_pool"]) {
      expect(DB.raw.prepare(`SELECT id FROM ${table}`).all()).toEqual([]);
    }
  });

  it("restores anomalous archived independent state as inactive with pools intact", async () => {
    const row = await create();
    DB.raw.prepare("UPDATE flows SET state='active', archived_at='2026-01-01' WHERE id=?").run(row.id);
    expect((await call("POST", `/api/admin/archive/flows/${row.id}/restore`)).status).toBe(200);
    expect(await get(row.id)).toMatchObject({
      state: "inactive",
      schema_revision: row.schema_revision,
      landing_pool: draft().landing_pool,
    });
  });

  async function click(flowId: string, flows: Record<string, unknown>[]) {
    const secret = "draft-fail-closed";
    const token = await createCt3().sign(
      {
        clickId: "seed",
        campaignId: "1",
        flowId,
        offerId: "1",
        landingId: "",
        variant: "",
        issuedAt: new Date().toISOString(),
      },
      secret,
    );
    const writeDataPoint = vi.fn();
    const isUnique = vi.fn(async () => ({ isUnique: true }));
    const response = await app.request(`/c/${token}`, {}, {
      CLICK_TOKEN_SECRET: secret,
      CLICK_TOKEN_SECRET_PREVIOUS: "",
      CLICK_AE: { writeDataPoint },
      DOMAIN_CONFIG_CACHE: {
        get: async (key: string) =>
          key === "flows:1"
            ? JSON.stringify(flows)
            : key === "offer:1"
              ? JSON.stringify({ offerId: "1", url: "https://offer.test" })
              : null,
      },
      UNIQUE_DO: { idFromName: () => "1", get: () => ({ isUnique }) },
    } as never);
    return { response, writeDataPoint, isUnique };
  }
  const runnable = {
    flowId: "8",
    campaignId: "1",
    landingOfferMode: "paired",
    state: "active",
    isDefault: 0,
    weight: 100,
    position: 0,
    offerId: "1",
  };

  it.each([{ flows: [] }, { flows: [runnable] }])(
    "rejects a deleted explicit Flow before fallback and uniqueness: %j",
    async ({ flows }) => {
      const { response, writeDataPoint, isUnique } = await click("7", flows);
      expect(response.status).toBe(404);
      expect(writeDataPoint).not.toHaveBeenCalled();
      expect(isUnique).not.toHaveBeenCalled();
    },
  );

  it.each([null, "unknown"])("rejects explicit unknown mode %j before token Offer fallback", async (mode) => {
    const { response, writeDataPoint, isUnique } = await click("7", [
      { ...runnable, flowId: "7", landingOfferMode: mode },
    ]);
    expect(response.status).toBe(404);
    expect(writeDataPoint).not.toHaveBeenCalled();
    expect(isUnique).not.toHaveBeenCalled();
  });

  it("refuses an anomalous active independent Flow selected by an ordinary Campaign link", async () => {
    const { response, writeDataPoint } = await click("", [{ ...runnable, landingOfferMode: "independent" }]);
    expect(response.status).toBe(404);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("allows an ordinary Campaign link to select its paired Flow alongside inactive drafts", async () => {
    const { response, writeDataPoint } = await click("", [
      { ...runnable, flowId: "7", landingOfferMode: "independent", state: "inactive" },
      runnable,
    ]);
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).origin).toBe("https://offer.test");
    expect(writeDataPoint).toHaveBeenCalledOnce();
    expect(writeDataPoint.mock.calls[0][0].blobs[2]).toBe("8");
  });
});
