import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

interface CreationResponse {
  row: { id: string; name: string; state: string; schema_rows: Record<string, unknown>[] };
  monitoring_tasks?: Record<string, unknown>[];
}

describe("atomic Flow creation with Monitoring (#172)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const put = vi.fn();
  const del = vi.fn();

  beforeEach(async () => {
    DB = await createTestD1();
    vi.clearAllMocks();
    DB.raw.exec("INSERT INTO offers (id,name,url) VALUES (1,'Offer','https://offer.example/')");
    DB.raw.exec("INSERT INTO landings (id,name) VALUES (1,'Landing')");
    DB.raw.exec("INSERT INTO campaigns (id,name,state) VALUES (1,'Campaign','inactive')");
  });
  afterEach(() => DB.close());

  const call = (method: string, path: string, body?: unknown) =>
    adminRequest(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { DB, DOMAIN_CONFIG_CACHE: { put, delete: del } },
    );
  const task = (state: "active" | "paused") => ({
    target_type: "url",
    target_value: "https://probe.example/",
    condition_type: "always",
    action_type: "do_nothing",
    state,
  });
  const flow = () => ({
    name: "Monitored draft",
    campaign_id: "1",
    state: "inactive",
    monitoring: 1,
    rows: [{ landing_id: "1", offer_id: "1", weight: 100, position: 0 }],
  });
  const draft = () => ({
    ...flow(),
    create_request_id: "0938579e-44ae-4c27-91fc-bb6d751bf3e6",
    monitoring_tasks: [task("active"), task("paused")],
  });
  const rows = (table: string): Record<string, unknown>[] => DB.raw.prepare(`SELECT * FROM ${table}`).all();

  it("accepts the inactive parent fixture through the existing writer", async () => {
    const response = await call("POST", "/api/admin/flows", flow());
    expect(response.status).toBe(201);
    const body = (await response.json()) as CreationResponse;
    expect(body.row).toMatchObject({ name: flow().name, state: "inactive", schema_rows: flow().rows });
    expect(rows("flows")).toHaveLength(1);
    expect(rows("flow_schema_rows")).toHaveLength(1);
    expect(rows("monitoring_tasks")).toHaveLength(0);
  });

  it("atomically creates parent, schema, monitoring tasks and original response receipt", async () => {
    const response = await call("POST", "/api/admin/flows", draft());
    expect(response.status).toBe(201);
    const body = (await response.json()) as CreationResponse;
    expect(body.row).toMatchObject({ name: flow().name, state: "inactive", schema_rows: flow().rows });
    // This assertion fails on the current writer because it silently ignores monitoring_tasks.
    expect(rows("monitoring_tasks")).toHaveLength(2);
    expect(body.monitoring_tasks).toEqual(rows("monitoring_tasks"));
    expect(body.monitoring_tasks).toEqual([
      expect.objectContaining({ ...task("active"), flow_id: Number(body.row.id), interval_minutes: 15 }),
      expect.objectContaining({ ...task("paused"), flow_id: Number(body.row.id), interval_minutes: 15 }),
    ]);
    const read = await call("GET", `/api/admin/flows/${body.row.id}/monitoring-tasks`);
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ tasks: body.monitoring_tasks });
    expect(rows("flows")).toHaveLength(1);
    expect(rows("flow_schema_rows")).toHaveLength(1);
    const receipts = rows("flow_creation_receipts");
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ request_id: draft().create_request_id, flow_id: Number(body.row.id) });
    expect(JSON.parse(String(receipts[0].response_json))).toEqual(body);
  });

  it("replays the original creation for the same UUID without duplicate writes", async () => {
    const firstResponse = await call("POST", "/api/admin/flows", draft());
    expect(firstResponse.status).toBe(201);
    const first = (await firstResponse.json()) as CreationResponse;
    const replayResponse = await call("POST", "/api/admin/flows", draft());
    expect(replayResponse.status).toBe(201);
    const replay = (await replayResponse.json()) as CreationResponse;
    // A valid current request instead creates a second parent with a different public ID.
    expect(replay.row.id).toBe(first.row.id);
    expect(replay).toEqual(first);
    expect(rows("flows")).toHaveLength(1);
    expect(rows("flow_schema_rows")).toHaveLength(1);
    expect(rows("monitoring_tasks")).toHaveLength(2);
    expect(rows("flow_creation_receipts")).toHaveLength(1);
  });
});
