import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";

describe("paired Flow reference eligibility", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  const put = vi.fn();
  beforeEach(async () => {
    DB = await createTestD1();
    vi.clearAllMocks();
    DB.raw.exec(
      "INSERT INTO offers(id,name,url) VALUES(1,'Offer','https://offer.test'); INSERT INTO landings(id,name) VALUES(1,'Landing')",
    );
  });
  afterEach(() => DB.close());
  const save = (body: unknown, id?: string) =>
    adminRequest(
      `/api/admin/flows${id ? `/${id}` : ""}`,
      {
        method: id ? "PUT" : "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      { DB, DOMAIN_CONFIG_CACHE: { put, delete: vi.fn() } },
    );

  it.each([
    ["offers", "status='archived'", { offer_id: "1" }],
    ["offers", "archived_at='2026-11-13'", { rows: [{ offer_id: "1" }] }],
    ["offers", "status='archived'", { rows: [{ offer_id: "1" }] }],
    ["landings", "state='archived'", { landing_id: "1" }],
    ["landings", "state='archived'", { rows: [{ landing_id: "1" }] }],
    ["landings", "archived_at='2026-11-13'", { landing_id: "1" }],
    ["landings", "archived_at='2026-11-13'", { rows: [{ landing_id: "1" }] }],
  ])("rejects %s %s references before persisting", async (table, change, targets) => {
    DB.raw.exec(`UPDATE ${table} SET ${change} WHERE id=1`);
    expect((await save({ name: "Invalid", ...targets })).status).toBe(400);
    expect(DB.raw.prepare("SELECT id FROM flows").all()).toEqual([]);
    expect(put).not.toHaveBeenCalled();
  });

  it("rejects missing targets and preserves an existing Flow on invalid replacement", async () => {
    const created = await save({ name: "Valid", offer_id: "1" });
    const { row } = (await created.json()) as { row: { id: string } };
    expect((await save({ offer_id: "999" }, row.id)).status).toBe(400);
    expect(DB.raw.prepare("SELECT offer_id FROM flows WHERE id=?").get(row.id)).toEqual({ offer_id: "1" });
    expect((await save({ name: "Missing landing", landing_id: "999" })).status).toBe(400);
    expect((await save({ rows: [{ offer_id: "999" }] }, row.id)).status).toBe(400);
  });

  it("allows repeated paused targets and repair of a legacy archived reference", async () => {
    DB.raw.exec("UPDATE offers SET status='paused' WHERE id=1; UPDATE landings SET state='paused' WHERE id=1");
    expect(
      (
        await save({
          name: "Draft",
          state: "inactive",
          offer_id: "1",
          rows: [{ offer_id: "1", landing_id: "1" }, { offer_id: "1" }],
        })
      ).status,
    ).toBe(201);
    DB.raw.exec("INSERT INTO flows(id,name,offer_id) VALUES(99,'Legacy','999')");
    expect((await save({ name: "Renamed" }, "99")).status).toBe(200);
    DB.raw.exec("UPDATE offers SET status='active' WHERE id=1");
    expect((await save({ offer_id: "1" }, "99")).status).toBe(200);
  });

  it.each([
    ["offers", "status", { offer_id: "1" }],
    ["offers", "status", { rows: [{ offer_id: "1" }] }],
    ["landings", "state", { landing_id: "1" }],
    ["landings", "state", { rows: [{ landing_id: "1" }] }],
  ])("requires active %s targets when creating, replacing or activating a Flow", async (table, column, targets) => {
    DB.raw.exec(`UPDATE ${table} SET ${column}='paused' WHERE id=1`);
    expect((await save({ name: "Active", state: "active", ...targets })).status).toBe(400);
    const draft = await save({ name: "Draft", state: "inactive", ...targets });
    expect(draft.status).toBe(201);
    const { row } = (await draft.json()) as { row: { id: string } };
    expect((await save({ state: "active" }, row.id)).status).toBe(400);
    DB.raw.exec("INSERT INTO flows(id,name,state) VALUES(98,'Legacy empty','active')");
    expect((await save(targets, "98")).status).toBe(400);
  });

  it("rechecks unchanged references when reactivating an inactive Flow", async () => {
    DB.raw.exec(
      "INSERT INTO flows(id,name,state,offer_id) VALUES(99,'Legacy','inactive','1'); UPDATE offers SET status='archived' WHERE id=1",
    );
    expect((await save({ state: "active" }, "99")).status).toBe(400);
  });

  it.each([{ direct_url: "https://direct.test" }, { action_type: "show_text", action_payload: "Hello" }])(
    "rejects contradictory new or changed targets but preserves historical metadata: %j",
    async (target) => {
      expect((await save({ name: "Conflict", offer_id: "1", ...target })).status).toBe(400);
      expect((await save({ name: "Conflict", landing_id: "1", ...target })).status).toBe(400);
      DB.raw.exec("INSERT INTO flows(id,name,offer_id,direct_url) VALUES(99,'Legacy','1','https://old.test')");
      expect((await save({ name: "Rename" }, "99")).status).toBe(200);
      expect((await save({ ...target }, "99")).status).toBe(400);
      expect((await save({ offer_id: null, landing_id: null, direct_url: null, ...target }, "99")).status).toBe(200);
    },
  );

  it("requires a runnable paired destination while retaining Campaign default fallback and inactive drafts", async () => {
    DB.raw.exec("INSERT INTO campaigns(id,name,default_offer_id) VALUES(1,'Default','1'),(2,'Empty',NULL)");
    const failed = await save({ name: "Empty", campaign_id: "2", state: "active" });
    expect(failed.status).toBe(400);
    expect(((await failed.json()) as { error: string }).error).toMatch(/offer|target|destination/i);
    expect((await save({ name: "Fallback", campaign_id: "1", state: "active" })).status).toBe(201);
    expect((await save({ name: "Draft", campaign_id: "2", state: "inactive" })).status).toBe(201);
    expect((await save({ name: "Zero rows", campaign_id: "2", rows: [{ offer_id: "1", weight: 0 }] })).status).toBe(
      400,
    );
  });

  it.each([false, true])(
    "rejects a reference paused between preflight and the atomic write (update=%s)",
    async (update) => {
      if (update) DB.raw.exec("INSERT INTO flows(id,name,state) VALUES(99,'Draft','inactive')");
      const batch = DB.batch.bind(DB);
      DB.batch = async (statements: D1PreparedStatement[]) => {
        if (
          statements.some((statement) =>
            /^(INSERT INTO|UPDATE) flows/.test((statement as unknown as { sql: string }).sql),
          )
        )
          DB.raw.exec("UPDATE offers SET status='paused' WHERE id=1");
        return batch(statements);
      };
      const result = await save(
        { name: "Race", state: "active", offer_id: "1", rows: [{ offer_id: "1" }] },
        update ? "99" : undefined,
      );
      expect(result.status).toBe(409);
      expect(DB.raw.prepare("SELECT name,state FROM flows").all()).toEqual(
        update ? [{ name: "Draft", state: "inactive" }] : [],
      );
      expect(DB.raw.prepare("SELECT id FROM flow_schema_rows").all()).toEqual([]);
    },
  );

  it.each(["fallback", "transfer"])("rechecks the Campaign %s dependency in the write transaction", async (kind) => {
    DB.raw.exec("INSERT INTO campaigns(id,name,default_offer_id) VALUES(1,'Source','1'),(2,'Destination','1')");
    const batch = DB.batch.bind(DB);
    DB.batch = async (statements: D1PreparedStatement[]) => {
      if (
        statements.some((statement) =>
          /^(INSERT INTO|UPDATE) flows/.test((statement as unknown as { sql: string }).sql),
        )
      )
        DB.raw.exec(
          kind === "fallback"
            ? "UPDATE campaigns SET default_offer_id=NULL WHERE id=1"
            : "UPDATE campaigns SET state='inactive' WHERE id=2",
        );
      return batch(statements);
    };
    const result = await save({
      name: "Race",
      campaign_id: "1",
      ...(kind === "transfer" ? { action_type: "send_to_campaign", action_payload: "2" } : {}),
    });
    expect(result.status).toBe(409);
    expect(DB.raw.prepare("SELECT id FROM flows").all()).toEqual([]);
  });
});
