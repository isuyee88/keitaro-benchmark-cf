import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("Flow Schema writes are exclusive and atomic", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let authorization: string;
  const secret = "flow-schema-contract-test-0123456789";
  const kv = { put: vi.fn(), delete: vi.fn() };
  beforeEach(async () => {
    DB = await createTestD1();
    authorization = `Bearer ${(await signJwt("admin", secret)).token}`;
    vi.clearAllMocks();
    DB.raw.exec("INSERT INTO flows (id, name, campaign_id) VALUES (1, 'Original', '1')");
    DB.raw.exec("INSERT INTO flow_schema_rows (flow_id, weight) VALUES ('1', 75)");
  });
  afterEach(() => DB.close());

  const write = (method: string, fields: Record<string, unknown>, db = DB) =>
    app.request(
      method === "POST" ? "https://tracker.test/api/admin/flows" : "https://tracker.test/api/admin/flows/1",
      {
        method,
        headers: { authorization, "content-type": "application/json" },
        body: JSON.stringify({ name: "Changed", campaign_id: "1", ...fields }),
      },
      { DB: db, ADMIN_JWT_SECRET: secret, DOMAIN_CONFIG_CACHE: kv } as never,
    );
  const original = () => {
    expect(DB.raw.prepare("SELECT name FROM flows").all()).toEqual([{ name: "Original" }]);
    expect(DB.raw.prepare("SELECT weight FROM flow_schema_rows").all()).toEqual([{ weight: 75 }]);
    expect(kv.put).not.toHaveBeenCalled();
    expect(kv.delete).not.toHaveBeenCalled();
  };

  for (const method of ["POST", "PUT"]) {
    it.each([
      { direct_url: "https://target.test", action_type: "show_text", rows: [] },
      { action_type: "show_text", rows: [{ offer_id: "1", weight: 100 }] },
      { direct_url: "https://", rows: [] },
      { direct_url: "https://tracker.test/loop", rows: [] },
      { direct_url: "https://user:secret@target.test", rows: [] },
    ])(`${method} rejects conflicting or unrunnable targets before any write: %j`, async (fields) => {
      expect((await write(method, fields)).status).toBe(400);
      original();
    });
  }

  it("omitted children block an Action switch; explicit [] atomically clears them", async () => {
    expect((await write("PUT", { action_type: "show_text", action_payload: "Hello" })).status).toBe(400);
    original();
    expect((await write("PUT", { action_type: "show_text", action_payload: "Hello", rows: [] })).status).toBe(200);
    expect(DB.raw.prepare("SELECT action_type, direct_url FROM flows WHERE id = 1").get()).toEqual({
      action_type: "show_text",
      direct_url: null,
    });
    expect(DB.raw.prepare("SELECT id FROM flow_schema_rows").all()).toEqual([]);
    expect(kv.put.mock.calls.map(([key]) => key).sort()).toEqual(["flows:1", "livecfg:v1:epoch:1"]);
    const epochValues = kv.put.mock.calls.filter(([key]) => key === "livecfg:v1:epoch:1").map(([, value]) => value);
    expect(epochValues).toHaveLength(1);
    expect(epochValues.every((value) => typeof value === "string" && value.length > 0)).toBe(true);
  });

  it("a concurrent row insertion blocks an Action write without changing the parent or KV", async () => {
    DB.raw.exec("DELETE FROM flow_schema_rows");
    const batch = DB.batch.bind(DB);
    const db = {
      ...DB,
      batch: async (statements: any[]) => {
        if (statements.some((s) => s.sql?.startsWith("UPDATE flows")))
          DB.raw.exec("INSERT INTO flow_schema_rows(flow_id,weight) VALUES (1,75)");
        return batch(statements);
      },
    };
    expect((await write("PUT", { action_type: "show_404" }, db)).status).toBe(409);
    original();
  });
});
