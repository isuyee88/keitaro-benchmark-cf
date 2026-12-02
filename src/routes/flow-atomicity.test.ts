import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { syncCampaignFlows } from "../lib/flow-config";

describe("Flow persistence failure boundaries (#195)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let authorization: string;
  const secret = "flow-atomicity-test-secret-0123456789";
  const kv = { put: vi.fn(), delete: vi.fn() };

  beforeEach(async () => {
    DB = await createTestD1();
    DB.raw.exec("INSERT INTO offers(id,name,url) VALUES(7,'O7','https://offer7.test'),(8,'O8','https://offer8.test')");
    authorization = `Bearer ${(await signJwt("admin", secret)).token}`;
    vi.clearAllMocks();
  });
  afterEach(() => DB.close());

  const request = (method: string, path: string, body?: unknown, db = DB) =>
    app.request(
      `/api/admin/flows${path}`,
      {
        method,
        headers: { authorization, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { DB: db, ADMIN_JWT_SECRET: secret, DOMAIN_CONFIG_CACHE: kv } as never,
    );

  const rejectChildInsert = () =>
    DB.raw.exec(`CREATE TRIGGER reject_flow_row BEFORE INSERT ON flow_schema_rows
      WHEN NEW.weight = 13 BEGIN SELECT RAISE(ABORT, 'injected child insert failure'); END`);

  function brokenChildReads() {
    return {
      ...DB,
      prepare: (sql: string) => {
        if (sql.includes("FROM flow_schema_rows")) {
          throw new Error("injected schema read failure");
        }
        return DB.prepare(sql);
      },
    };
  }

  it("rolls back the parent and every child after an insert failure; a retry creates only one Flow", async () => {
    rejectChildInsert();
    const body = { name: "Atomic Flow", campaign_id: "1", state: "inactive", rows: [{ weight: 60 }, { weight: 13 }] };
    const failed = await request("POST", "", body);
    expect(failed.status).toBe(500);
    expect(DB.raw.prepare("SELECT id FROM flows").all()).toEqual([]);
    expect(DB.raw.prepare("SELECT id FROM flow_schema_rows").all()).toEqual([]);
    expect(kv.put).not.toHaveBeenCalled();

    DB.raw.exec("DROP TRIGGER reject_flow_row");
    const retry = await request("POST", "", body);
    expect(retry.status).toBe(201);
    expect(DB.raw.prepare("SELECT name FROM flows").all()).toEqual([{ name: "Atomic Flow" }]);
    expect(DB.raw.prepare("SELECT weight FROM flow_schema_rows ORDER BY id").all()).toEqual([
      { weight: 60 },
      { weight: 13 },
    ]);
    expect(kv.put.mock.calls.map(([key]) => key).sort()).toEqual(["flows:1", "livecfg:v1:epoch:1"]);
    const epochValues = kv.put.mock.calls.filter(([key]) => key === "livecfg:v1:epoch:1").map(([, value]) => value);
    expect(epochValues).toHaveLength(1);
    expect(epochValues.every((value) => typeof value === "string" && value.length > 0)).toBe(true);
  });

  it("attaches all rows to the returned parent despite different child IDs and deleted high-water IDs", async () => {
    DB.raw.exec(
      "INSERT INTO flows (id, name) VALUES (1, 'Existing'), (90, 'Deleted'); DELETE FROM flows WHERE id = 90",
    );
    DB.raw.exec("INSERT INTO flow_schema_rows (id, flow_id, weight) VALUES (500, '1', 99)");
    const response = await request("POST", "", {
      name: "Multi-row",
      campaign_id: "1",
      rows: [
        { offer_id: "7", weight: 60, position: 1 },
        { offer_id: "8", weight: 40, position: 2 },
      ],
    });
    expect(response.status).toBe(201);
    const { row } = (await response.json()) as { row: { id: string } };
    expect(Number(row.id)).toBeGreaterThan(90);
    expect(
      DB.raw.prepare("SELECT offer_id, weight FROM flow_schema_rows WHERE flow_id = ? ORDER BY position").all(row.id),
    ).toEqual([
      { offer_id: "7", weight: 60 },
      { offer_id: "8", weight: 40 },
    ]);
    expect(DB.raw.prepare("SELECT weight FROM flow_schema_rows WHERE flow_id = '1'").all()).toEqual([{ weight: 99 }]);
    const snapshot = JSON.parse(kv.put.mock.calls[0][1]);
    expect(snapshot.find((flow: { flowId: string }) => flow.flowId === row.id).rows).toHaveLength(2);
  });

  it("keeps the previous parent and rows when a PUT child replacement fails", async () => {
    DB.raw.exec("INSERT INTO flows (id, name, campaign_id,state) VALUES (1, 'Original', '1','inactive')");
    DB.raw.exec("INSERT INTO flow_schema_rows (flow_id, weight) VALUES ('1', 75)");
    rejectChildInsert();
    const response = await request("PUT", "/1", { name: "Changed", rows: [{ weight: 13 }] });
    expect(response.status).toBe(500);
    expect(DB.raw.prepare("SELECT name FROM flows WHERE id = 1").get()).toEqual({ name: "Original" });
    expect(DB.raw.prepare("SELECT weight FROM flow_schema_rows WHERE flow_id = '1'").all()).toEqual([{ weight: 75 }]);
    expect(kv.put).not.toHaveBeenCalled();
  });

  it("surfaces child-read failures instead of returning an empty schema, and supports retry", async () => {
    DB.raw.exec("INSERT INTO flows (id, name) VALUES (1, 'Original')");
    DB.raw.exec("INSERT INTO flow_schema_rows (flow_id, weight) VALUES ('1', 75)");
    const failed = await request("GET", "/1", undefined, brokenChildReads());
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain('"schema_rows":[]');
    const retry = await request("GET", "/1");
    expect(retry.status).toBe(200);
    expect(((await retry.json()) as { row: { schema_rows: unknown[] } }).row.schema_rows).toHaveLength(1);
  });

  it("does not publish a degraded KV snapshot when schema reads fail", async () => {
    DB.raw.exec("INSERT INTO flows (id, name, campaign_id) VALUES (1, 'Original', '1')");
    await expect(syncCampaignFlows(kv as never, brokenChildReads(), "1")).rejects.toThrow(
      "injected schema read failure",
    );
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();
  });

  it("rejects direct URL plus rows without persisting a parent", async () => {
    const response = await request("POST", "", {
      name: "Invalid",
      direct_url: "https://example.com",
      rows: [{ weight: 100 }],
    });
    expect(response.status).toBe(400);
    expect(DB.raw.prepare("SELECT id FROM flows").all()).toEqual([]);
  });

  it("keeps omitted rows, clears explicit empty rows, and preserves children when archived", async () => {
    const created = await request("POST", "", {
      name: "Lifecycle",
      state: "inactive",
      campaign_id: "1",
      rows: [{ offer_id: "7", weight: 75 }],
    });
    const { row } = (await created.json()) as { row: { id: string } };
    expect((await request("PUT", `/${row.id}`, { name: "Renamed" })).status).toBe(200);
    const detail = await request("GET", `/${row.id}`);
    expect(((await detail.json()) as { row: { schema_rows: unknown[] } }).row.schema_rows).toHaveLength(1);
    expect((await request("PUT", `/${row.id}`, { name: "Renamed", rows: [] })).status).toBe(200);
    expect(DB.raw.prepare("SELECT id FROM flow_schema_rows WHERE flow_id = ?").all(row.id)).toEqual([]);
    expect((await request("PUT", `/${row.id}`, { name: "Renamed", rows: [{ weight: 75 }] })).status).toBe(200);
    expect((await request("DELETE", `/${row.id}`)).status).toBe(200);
    expect((await request("GET", `/${row.id}`)).status).toBe(404);
    expect(DB.raw.prepare("SELECT weight FROM flow_schema_rows WHERE flow_id = ?").all(row.id)).toEqual([
      { weight: 75 },
    ]);
  });

  it("keeps consecutive creates and their children distinct", async () => {
    for (const weight of [25, 75]) {
      const response = await request("POST", "", { name: `Flow ${weight}`, state: "inactive", rows: [{ weight }] });
      expect(response.status).toBe(201);
      const { row } = (await response.json()) as { row: { id: string } };
      expect(DB.raw.prepare("SELECT weight FROM flow_schema_rows WHERE flow_id = ?").all(row.id)).toEqual([{ weight }]);
    }
    expect(DB.raw.prepare("SELECT id FROM flows").all()).toHaveLength(2);
  });
});
