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
    expect(kv.put).toHaveBeenCalledTimes(1);
  });

  it("a concurrent row insertion blocks an Action write without changing the parent or KV", async () => {
    DB.raw.exec("DELETE FROM flow_schema_rows");
    const prepare = DB.prepare.bind(DB);
    const db = {
      ...DB,
      prepare: (sql: string) => {
        const statement = prepare(sql);
        if (sql === "SELECT COUNT(*) AS n FROM flow_schema_rows WHERE flow_id = ?")
          return {
            bind: (...params: unknown[]) => ({
              first: async () => {
                const result = await statement.bind(...params).first();
                DB.raw.exec("INSERT INTO flow_schema_rows (flow_id, weight) VALUES ('1', 75)");
                return result;
              },
            }),
          };
        return statement;
      },
    };
    expect((await write("PUT", { action_type: "show_404" }, db)).status).toBe(400);
    original();
  });
});
