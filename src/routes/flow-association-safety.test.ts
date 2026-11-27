import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { loadLiveClickConfig } from "../lib/live-click-config";

describe("shared Flow association route safety", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
    DB.raw.exec(`
      INSERT INTO campaigns(id,name,state) VALUES(1,'A','active'),(2,'B','active');
      INSERT INTO offers(id,name,url) VALUES(1,'Fallback','https://offer.test');
      INSERT INTO flows(id,campaign_id,name,direct_url) VALUES
        (10,'1','Shared','https://shared.test'),(11,NULL,'Spare','https://spare.test');
      INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('1','10'),('2','10');
    `);
  });
  afterEach(() => DB.close());
  const call = (method: string, path: string, body?: unknown) =>
    adminRequest(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      },
      { DB, DOMAIN_CONFIG_CACHE: { get: vi.fn(), put: vi.fn(), delete: vi.fn() } },
    );

  it.each([undefined, { state: "inactive" }, { weight: 0 }])(
    "rejects removing Campaign B's last executable route: %j",
    async (patch) => {
      const response = await call(patch ? "PATCH" : "DELETE", "/api/admin/flows/10/attach/2", patch);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining("Campaign 2") });
      expect(DB.raw.prepare("SELECT weight,state FROM campaign_flows WHERE campaign_id='2'").get()).toEqual({
        weight: 100,
        state: "active",
      });
      expect((await loadLiveClickConfig(DB, "2"))!.flows.map((f) => f.flowId)).toContain("10");
    },
  );

  it("does not count a zero-weight association as a surviving weighted route", async () => {
    DB.raw.exec("INSERT INTO campaign_flows(campaign_id,flow_id,weight) VALUES('2','11',0)");
    expect((await call("DELETE", "/api/admin/flows/10/attach/2")).status).toBe(409);
  });

  it.each(["fallback", "spare", "inactive"])("allows detach with %s and preserves A", async (kind) => {
    if (kind === "fallback") DB.raw.exec("UPDATE campaigns SET default_offer_id='1' WHERE id=2");
    if (kind === "spare") DB.raw.exec("INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('2','11')");
    if (kind === "inactive") DB.raw.exec("UPDATE campaigns SET state='inactive' WHERE id=2");
    expect((await call("DELETE", "/api/admin/flows/10/attach/2")).status).toBe(200);
    expect(DB.raw.prepare("SELECT campaign_id FROM campaign_flows WHERE flow_id='10'").all()).toEqual([
      { campaign_id: "1" },
    ]);
    expect(DB.raw.prepare("SELECT campaign_id FROM flows WHERE id=10").get()).toEqual({ campaign_id: "1" });
  });

  it.each(["DELETE", "PATCH"])("rejects concurrent fallback loss during %s atomically", async (method) => {
    DB.raw.exec("UPDATE campaigns SET default_offer_id='1' WHERE id=2");
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = (sql: string) => {
      if (!injected && /^(?:UPDATE flows SET campaign_id|INSERT INTO campaign_flows)/.test(sql)) {
        injected = true;
        DB.raw.exec("UPDATE campaigns SET default_offer_id=NULL WHERE id=2");
      }
      return prepare(sql);
    };
    const response = await call(
      method,
      "/api/admin/flows/10/attach/2",
      method === "PATCH" ? { state: "inactive" } : undefined,
    );
    expect(injected).toBe(true);
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT state FROM campaign_flows WHERE campaign_id='2'").get()).toEqual({ state: "active" });
  });

  it("refuses to attach a Transfer Flow to its destination, without partial attachment", async () => {
    DB.raw.exec("UPDATE flows SET direct_url=NULL,action_type='send_to_campaign',action_payload='2' WHERE id=11");
    const response = await call("POST", "/api/admin/flows/11/attach", { campaign_ids: ["1", "2"] });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("self") });
    expect(DB.raw.prepare("SELECT * FROM campaign_flows WHERE flow_id='11'").all()).toEqual([]);
  });

  it("validates Transfer activation using the requested Campaign rather than the mirror", async () => {
    DB.raw.exec(
      "UPDATE flows SET direct_url=NULL,action_type='send_to_campaign',action_payload='2' WHERE id=10; UPDATE campaign_flows SET state='inactive' WHERE campaign_id='2'",
    );
    const response = await call("PATCH", "/api/admin/flows/10/attach/2", { state: "active" });
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT state FROM campaign_flows WHERE campaign_id='2'").get()).toEqual({
      state: "inactive",
    });
  });

  it("protects mirror-only legacy detach and materializes a valid legacy PATCH", async () => {
    DB.raw.exec("DELETE FROM campaign_flows WHERE flow_id='10'; UPDATE flows SET campaign_id='2' WHERE id=10");
    expect((await call("DELETE", "/api/admin/flows/10/attach/2")).status).toBe(409);
    expect((await call("PATCH", "/api/admin/flows/10/attach/2", { position: 7, weight: 42 })).status).toBe(200);
    expect(DB.raw.prepare("SELECT position,weight FROM campaign_flows WHERE campaign_id='2'").get()).toEqual({
      position: 7,
      weight: 42,
    });
    expect((await call("DELETE", "/api/admin/flows/10")).status).toBe(409);
  });

  it("preserves the original legacy Campaign when first sharing its Flow", async () => {
    DB.raw.exec("DELETE FROM campaign_flows WHERE flow_id='10'");
    expect((await call("POST", "/api/admin/flows/10/attach", { campaign_ids: ["2"] })).status).toBe(201);
    expect((await loadLiveClickConfig(DB, "1"))!.flows.map((f) => f.flowId)).toContain("10");
    expect(
      DB.raw.prepare("SELECT campaign_id FROM campaign_flows WHERE flow_id='10' ORDER BY campaign_id").all(),
    ).toEqual([{ campaign_id: "1" }, { campaign_id: "2" }]);
  });

  it("cannot introduce a Transfer self-loop through the shared Flow editor", async () => {
    const response = await call("PUT", "/api/admin/flows/10", {
      direct_url: null,
      action_type: "send_to_campaign",
      action_payload: "2",
    });
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT direct_url FROM flows WHERE id=10").get()).toEqual({
      direct_url: "https://shared.test",
    });
  });

  it("retains a Campaign override while validating and propagating other global routing fields", async () => {
    DB.raw.exec(
      "UPDATE campaign_flows SET weight=42 WHERE campaign_id='2'; UPDATE campaigns SET default_offer_id='1' WHERE id=1",
    );
    const response = await call("PUT", "/api/admin/flows/10", { weight: 0, position: 7 });
    expect(response.status).toBe(200);
    expect(DB.raw.prepare("SELECT weight,position FROM campaign_flows WHERE campaign_id='2'").get()).toEqual({
      weight: 42,
      position: 7,
    });
  });

  it("rejects attaching a Flow that became a self-transfer after its preflight", async () => {
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = (sql: string) => {
      if (!injected && sql.startsWith("INSERT INTO campaign_flows")) {
        injected = true;
        DB.raw.exec("UPDATE flows SET direct_url=NULL,action_type='send_to_campaign',action_payload='2' WHERE id=11");
      }
      return prepare(sql);
    };
    await call("POST", "/api/admin/flows/11/attach", { campaign_ids: ["2"] });
    expect(injected).toBe(true);
    expect(DB.raw.prepare("SELECT * FROM campaign_flows WHERE flow_id='11'").all()).toEqual([]);
  });

  it("propagates routing inside the parent transaction before a concurrent fallback edit", async () => {
    DB.raw.exec("UPDATE campaigns SET default_offer_id='1'");
    const batch = DB.batch;
    let injected = false;
    let competingStatus = 0;
    DB.batch = async (statements: unknown[]) => {
      const result = await batch(statements);
      if (!injected && DB.raw.prepare("SELECT weight FROM flows WHERE id=10").get().weight === 0) {
        injected = true;
        competingStatus = (
          await call("PUT", "/api/admin/campaigns/2", { name: "B", state: "active", default_offer_id: null })
        ).status;
      }
      return result;
    };
    expect((await call("PUT", "/api/admin/flows/10", { weight: 0 })).status).toBe(200);
    expect(injected).toBe(true);
    expect(competingStatus).toBe(400);
    expect(DB.raw.prepare("SELECT default_offer_id FROM campaigns WHERE id=2").get()).toEqual({
      default_offer_id: "1",
    });
  });

  it("rejects a Transfer save if its destination attaches after membership validation", async () => {
    DB.raw.exec("DELETE FROM campaign_flows WHERE campaign_id='2'");
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = (sql: string) => {
      if (!injected && sql.startsWith("UPDATE flows SET") && sql.includes("schema_revision = ?")) {
        injected = true;
        DB.raw.exec("INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('2','10')");
      }
      return prepare(sql);
    };
    const response = await call("PUT", "/api/admin/flows/10", {
      direct_url: null,
      action_type: "send_to_campaign",
      action_payload: "2",
    });
    expect(injected).toBe(true);
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT direct_url FROM flows WHERE id=10").get()).toEqual({
      direct_url: "https://shared.test",
    });
  });

  it("preserves a zero-weight legacy Default when its original slot is occupied", async () => {
    DB.raw.exec(`
      DELETE FROM campaign_flows WHERE flow_id='10';
      UPDATE flows SET weight=0,is_default=1 WHERE id=10;
      INSERT INTO campaign_flows(campaign_id,flow_id,is_default,state) VALUES('1','11',1,'inactive');
    `);
    expect((await loadLiveClickConfig(DB, "1"))!.flows.find((flow) => flow.flowId === "10")?.isDefault).toBe(1);
    const response = await call("POST", "/api/admin/flows/10/attach", { campaign_ids: ["2", "1"] });
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT campaign_id FROM campaign_flows WHERE flow_id='10'").all()).toEqual([]);
    expect(DB.raw.prepare("SELECT campaign_id FROM flows WHERE id=10").get()).toEqual({ campaign_id: "1" });
  });

  it("rejects propagation when an association override changes during global save", async () => {
    DB.raw.exec(
      "UPDATE campaign_flows SET weight=42 WHERE campaign_id='2'; UPDATE campaigns SET default_offer_id='1' WHERE id=1",
    );
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (sql.startsWith("SELECT * FROM campaign_flows WHERE flow_id=? AND campaign_id=?")) {
        const bind = statement.bind.bind(statement);
        statement.bind = (...params: unknown[]) => {
          const bound = bind(...params);
          const first = bound.first.bind(bound);
          bound.first = async () => {
            const row = await first();
            if (!injected && params[1] === "2") {
              injected = true;
              DB.raw.exec("UPDATE campaign_flows SET weight=100 WHERE campaign_id='2' AND flow_id='10'");
            }
            return row;
          };
          return bound;
        };
      }
      return statement;
    };
    const response = await call("PUT", "/api/admin/flows/10", { weight: 0 });
    expect(injected).toBe(true);
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT weight FROM flows WHERE id=10").get()).toEqual({ weight: 100 });
    expect(DB.raw.prepare("SELECT weight FROM campaign_flows WHERE campaign_id='2' AND flow_id='10'").get()).toEqual({
      weight: 100,
    });
  });

  it("propagates a global routing edit to five Campaigns within the D1 parameter limit", async () => {
    DB.raw.exec(`
      INSERT INTO campaigns(id,name,state) VALUES(3,'C','active'),(4,'D','active'),(5,'E','active');
      INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('3','10'),('4','10'),('5','10');
    `);
    const prepare = DB.prepare;
    DB.prepare = (sql: string) => {
      const statement = prepare(sql);
      const bind = statement.bind.bind(statement);
      statement.bind = (...params: unknown[]) => {
        if (params.length > 100) throw new Error(`D1 parameter limit: ${params.length}`);
        return bind(...params);
      };
      return statement;
    };
    expect((await call("PUT", "/api/admin/flows/10", { weight: 80 })).status).toBe(200);
    expect(DB.raw.prepare("SELECT weight FROM campaign_flows WHERE flow_id='10' ORDER BY campaign_id").all()).toEqual(
      Array.from({ length: 5 }, () => ({ weight: 80 })),
    );
  });

  it.each([1, 2])("attaches a Regular Flow when another request fills slot %s before insert", async (kind) => {
    DB.raw.prepare("UPDATE flows SET is_default=? WHERE id=11").run(kind);
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = (sql: string) => {
      if (!injected && sql.startsWith("INSERT INTO campaign_flows")) {
        injected = true;
        DB.raw.prepare("UPDATE campaign_flows SET is_default=? WHERE campaign_id='2' AND flow_id='10'").run(kind);
      }
      return prepare(sql);
    };
    const response = await call("POST", "/api/admin/flows/11/attach", { campaign_ids: ["2"] });
    expect(injected).toBe(true);
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ attached: 1, skipped: 0 });
    expect(
      DB.raw.prepare("SELECT flow_id,is_default FROM campaign_flows WHERE campaign_id='2' ORDER BY flow_id").all(),
    ).toEqual([
      { flow_id: "10", is_default: kind },
      { flow_id: "11", is_default: 0 },
    ]);
  });
});
