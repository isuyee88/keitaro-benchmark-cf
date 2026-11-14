import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flowSchema } from "../lib/entities";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const valid = '{"country":["US"]}';
const dormant = [
  '{"country":',
  '{"unknown_legacy":["value"]}',
  '{"version":2,"rows":[{"type":"keyword","operator":"IS","match":"regex","values":["["]}]}',
];

describe("Default Flow storage and executable filter boundary (#328)", () => {
  it.each(dormant)("preserves bounded dormant filters on Default: %s", (filters) => {
    expect(flowSchema.parse({ name: "Default", is_default: 1, filters, position: 9999, weight: 0 })).toMatchObject({
      filters,
      position: 9999,
      weight: 0,
    });
  });
  it.each([0, 2])("keeps strict executable validation for type %i even when inactive", (is_default) => {
    for (const filters of dormant) {
      const result = flowSchema.safeParse({ name: "Executable", state: "inactive", is_default, filters });
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.issues.some((issue) => issue.path.join(".") === "filters")).toBe(true);
    }
  });
  it.each([0, 1, 2])("enforces storage types and raw length before normalization for type %i", (is_default) => {
    for (const filters of [5, true, [], {}, " ".repeat(32769), " ".repeat(32768) + valid]) {
      expect(flowSchema.safeParse({ name: "Storage", is_default, filters }).success).toBe(false);
    }
    for (const filters of [null, "", valid]) {
      expect(flowSchema.parse({ name: "Storage", is_default, filters }).filters).toBe(filters);
    }
    expect(flowSchema.parse({ name: "Storage", is_default, filters: `  ${valid}\n` }).filters).toBe(valid);
  });
  it("allows exactly 32768 raw characters and retains trim compatibility", () => {
    expect(flowSchema.parse({ name: "Default", is_default: 1, filters: "x".repeat(32768) }).filters).toHaveLength(
      32768,
    );
    expect(flowSchema.parse({ name: "Default", is_default: 1, filters: " ".repeat(32768) }).filters).toBe("");
  });
  it("uses the shared parser UTF-16 length boundary for astral Unicode", () => {
    expect(flowSchema.parse({ name: "Default", is_default: 1, filters: "😀".repeat(16384) }).filters).toHaveLength(
      32768,
    );
    for (const is_default of [0, 1, 2])
      expect(flowSchema.safeParse({ name: "Unicode", is_default, filters: "😀".repeat(16385) }).success).toBe(false);
  });
  it("keeps numeric storage and unrelated Action validation on Default", () => {
    for (const key of ["position", "weight"])
      for (const value of [-1, 0.5, 10001, "4", null])
        expect(flowSchema.safeParse({ name: "Default", is_default: 1, [key]: value }).success).toBe(false);
    expect(
      flowSchema.safeParse({
        name: "Default",
        is_default: 1,
        campaign_id: "1",
        action_type: "send_to_campaign",
        action_payload: "1",
      }).success,
    ).toBe(false);
    expect(
      flowSchema.safeParse({
        name: "Regular",
        is_default: 0,
        campaign_id: "1",
        action_type: "send_to_campaign",
        action_payload: "2",
        filters: dormant[0],
      }).success,
    ).toBe(false);
  });
});

describe("Default Flow API transitions and receipt compatibility (#328)", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const put = vi.fn();
  const del = vi.fn();
  beforeEach(async () => {
    DB = await createTestD1();
    vi.clearAllMocks();
    DB.raw.exec("INSERT INTO campaigns(id,name,state) VALUES(1,'Source','inactive'),(2,'Target','inactive')");
    DB.raw
      .prepare(
        "INSERT INTO flows(id,name,campaign_id,is_default,state,filters,position,weight,is_favourite) VALUES(1,'Existing','1',1,'inactive',?,77,13,1)",
      )
      .run(dormant[0]);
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
  const snapshot = () =>
    Object.fromEntries(
      [
        "flows",
        "flow_schema_rows",
        "flow_landing_pool",
        "flow_offer_pool",
        "flow_creation_receipts",
        "monitoring_tasks",
      ].map((table) => [table, DB.raw.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()]),
    );

  it("partial PUT updates Default metadata while preserving dormant fields", async () => {
    const response = await call("PUT", "/api/admin/flows/1", { notes: "Still repairable" });
    expect(response.status).toBe(200);
    const read = await call("GET", "/api/admin/flows/1");
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      row: { is_default: 1, filters: dormant[0], position: 77, weight: 13, notes: "Still repairable" },
    });
  });
  it.each([0, 2])("rejects partial Default to executable type %i before any write", async (is_default) => {
    const before = snapshot();
    const response = await call("PUT", "/api/admin/flows/1", { is_default });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      issues: expect.arrayContaining([expect.objectContaining({ path: "filters" })]),
    });
    expect(snapshot()).toEqual(before);
    expect(put).not.toHaveBeenCalled();
  });
  it("validates final merged type for simultaneous type/filter changes", async () => {
    expect((await call("PUT", "/api/admin/flows/1", { is_default: 2, filters: valid })).status).toBe(200);
    expect((await call("PUT", "/api/admin/flows/1", { is_default: 1, filters: dormant[1] })).status).toBe(200);
    expect(DB.raw.prepare("SELECT is_default,filters,position,weight FROM flows WHERE id=1").get()).toEqual({
      is_default: 1,
      filters: dormant[1],
      position: 77,
      weight: 13,
    });
  });
  it.each(["POST", "PUT"])("%s rejects oversized padding and non-string filters without writes", async (method) => {
    const before = snapshot();
    for (const filters of [" ".repeat(32769), { country: ["US"] }]) {
      const response = await call(method, method === "POST" ? "/api/admin/flows" : "/api/admin/flows/1", {
        name: "Default",
        state: "inactive",
        is_default: 1,
        filters,
      });
      expect(response.status).toBe(400);
      expect(snapshot()).toEqual(before);
    }
  });
  it("creates and replays dormant Default without duplicating Flow or receipt", async () => {
    const payload = {
      name: "New Default",
      campaign_id: "1",
      state: "inactive",
      is_default: 1,
      filters: dormant[0],
      position: 99,
      weight: 0,
      create_request_id: "0938579e-44ae-4c27-91fc-bb6d751bf328",
      monitoring_tasks: [],
    };
    const first = await call("POST", "/api/admin/flows", payload);
    expect(first.status).toBe(201);
    const original = await first.json();
    const before = snapshot();
    const retry = await call("POST", "/api/admin/flows", payload);
    expect(retry.status).toBe(201);
    expect(await retry.json()).toEqual(original);
    expect(snapshot()).toEqual(before);
  });
  it("replays existing normalized valid filters when the same UUID carries outer whitespace", async () => {
    const payload = {
      name: "Compatible Default",
      campaign_id: "1",
      state: "inactive",
      is_default: 1,
      filters: valid,
      create_request_id: "1938579e-44ae-4c27-91fc-bb6d751bf328",
      monitoring_tasks: [],
    };
    const first = await call("POST", "/api/admin/flows", payload);
    expect(first.status).toBe(201);
    const original = await first.json();
    const before = snapshot();
    const retry = await call("POST", "/api/admin/flows", { ...payload, filters: ` \n${valid}\t` });
    expect(retry.status).toBe(201);
    expect(await retry.json()).toEqual(original);
    expect(snapshot()).toEqual(before);
  });
  it("revalidates dormant Favourite after converting it to Regular, without writes", async () => {
    const before = snapshot();
    const response = await call("POST", "/api/admin/flows/favourites/insert", {
      source_flow_id: "1",
      target_campaign_id: "2",
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "Favourite Flow is not valid in the target Campaign" });
    expect(snapshot()).toEqual(before);
    expect(put).not.toHaveBeenCalled();
  });
});
