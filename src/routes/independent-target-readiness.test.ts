import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { adminRequest } from "../lib/testing/admin-request";
import { attachFlows } from "../lib/campaign-flows";

describe("independent Offer delivery readiness", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
    DB.exec(`INSERT INTO offers(id,name,url) VALUES(1,'External','https://offer.example/'),(2,'Tracker','https://tracker.example/api/health');
      INSERT INTO domains(id,hostname) VALUES(1,'campaign.example');
      INSERT INTO campaigns(id,name,state,domain_id,default_offer_id) VALUES(1,'Campaign','active','1','1');`);
  });
  afterEach(() => DB.close());
  const call = (path: string, body: Record<string, unknown>, method = "POST") =>
    adminRequest(
      `http://127.0.0.1:8810/api/admin/${path}`,
      {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      {
        DB,
        TRACKER_ORIGIN: "https://tracker.example",
        CLICK_TOKEN_SECRET: "readiness-click-secret-0123456789",
        DOMAIN_CONFIG_CACHE: { get: vi.fn(), put: vi.fn(), delete: vi.fn() },
      },
    );
  const flow = (over: Record<string, unknown> = {}) => ({
    name: "Independent",
    campaign_id: "1",
    state: "active",
    landing_offer_mode: "independent",
    offer_pool: [{ offer_id: "1", weight: 100 }],
    ...over,
  });
  const insertLive = () =>
    DB.exec(
      `INSERT INTO flows(id,campaign_id,name,landing_offer_mode) VALUES(1,'1','Live','independent'); INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES('1','1')`,
    );

  it.each([
    "https://tracker.example/health",
    "http://tracker.example./c/1",
    "https://campaign.example/health",
    "https://user:secret@offer.example/",
  ])("rejects nonexecutable active Offer %s from localhost management", async (url) => {
    DB.raw.prepare("UPDATE offers SET url=? WHERE id=1").run(url);
    const result = await call("flows", flow());
    expect(result.status).toBe(400);
    expect(await result.json()).toMatchObject({ error: expect.stringMatching(/Offer.*URL|external.*Offer/i) });
    expect(DB.raw.prepare("SELECT id FROM flows").all()).toEqual([]);
  });

  it("keeps invalid inactive drafts repairable but rejects activation and an active pool replacement", async () => {
    const created = await call("flows", flow({ state: "inactive", offer_pool: [{ offer_id: "2" }] }));
    expect(created.status).toBe(201);
    const { row } = (await created.json()) as { row: Record<string, unknown> };
    expect(
      (await call(`flows/${row.id}`, { schema_revision: row.schema_revision, state: "active" }, "PUT")).status,
    ).toBe(400);
    DB.exec("DELETE FROM flow_offer_pool; DELETE FROM flows");
    insertLive();
    expect((await call("flows/1", { schema_revision: "legacy", offer_pool: [{ offer_id: "2" }] }, "PUT")).status).toBe(
      400,
    );
  });

  it("rejects Campaign activation and link readiness for an invalid independent target", async () => {
    insertLive();
    DB.exec(
      "UPDATE offers SET url='https://tracker.example/health' WHERE id=1; UPDATE campaigns SET state='inactive' WHERE id=1",
    );
    expect((await call("campaigns/1", { name: "Campaign", state: "active", domain_id: "1" }, "PUT")).status).toBe(400);
    DB.exec("UPDATE campaigns SET state='active' WHERE id=1");
    expect((await call("tracking-links", { campaignId: "1" })).status).toBe(409);
  });

  // Both readiness readers must enumerate the same Flow set the click path resolves. Keyed on
  // `flows.campaign_id` (the derived mirror) they reported nothing for a shared Flow in any Campaign
  // other than the one the mirror happens to name, so an unrunnable shared route looked healthy.
  it("reports a shared Flow's invalid target for the Campaign the mirror does not name", async () => {
    insertLive();
    DB.exec(
      "INSERT INTO campaigns(id,name,state,domain_id,default_offer_id) VALUES(2,'Shared','active','1','1'); UPDATE offers SET url='https://tracker.example/health' WHERE id=1",
    );
    await attachFlows(DB, "1", ["1", "2"]);
    expect(DB.raw.prepare("SELECT campaign_id FROM flows WHERE id=1").get()).toEqual({ campaign_id: "1" });
    expect((await call("tracking-links", { campaignId: "2" })).status).toBe(409);
  });

  it("protects a referenced Offer URL while allowing repair after deactivation", async () => {
    insertLive();
    expect(
      (await call("offers/1", { name: "External", status: "active", url: "https://tracker.example/c/1" }, "PUT"))
        .status,
    ).toBe(400);
    expect(DB.raw.prepare("SELECT url FROM offers WHERE id=1").get()).toEqual({ url: "https://offer.example/" });
    DB.exec("UPDATE flows SET state='inactive' WHERE id=1");
    expect(
      (await call("offers/1", { name: "Draft", status: "active", url: "https://tracker.example/c/1" }, "PUT")).status,
    ).toBe(200);
  });

  it.each([0, 1])("checks reachable capacity alternatives at cap %s and their later edits", async (cap) => {
    insertLive();
    const edit = {
      name: "External",
      status: "active",
      url: "https://offer.example/",
      conversion_cap_enabled: 1,
      total_cap: cap,
      alternative_offer_id: "2",
    };
    expect((await call("offers/1", edit, "PUT")).status).toBe(400);
    DB.exec(
      `UPDATE offers SET conversion_cap_enabled=1,total_cap=${cap},alternative_offer_id='2' WHERE id=1; UPDATE offers SET url='https://other.example' WHERE id=2`,
    );
    expect(
      (await call("offers/2", { name: "Other", status: "active", url: "https://tracker.example/c/1" }, "PUT")).status,
    ).toBe(400);
    DB.exec(
      "UPDATE flows SET state='inactive' WHERE id=1; UPDATE offers SET url='https://tracker.example/c/1' WHERE id=2",
    );
    expect((await call("flows/1", { schema_revision: "legacy", state: "active" }, "PUT")).status).toBe(400);
  });

  it("checks a changed Campaign domain and a renamed Domain", async () => {
    insertLive();
    DB.exec("INSERT INTO domains(id,hostname) VALUES(2,'offer.example')");
    expect(
      (await call("campaigns/1", { name: "Campaign", state: "active", domain_id: "2", default_offer_id: "1" }, "PUT"))
        .status,
    ).toBe(400);
    expect((await call("domains/1", { hostname: "offer.example", campaign_id: "1" }, "PUT")).status).toBe(400);
  });

  it.each(["offer", "domain", "campaign-domain"])(
    "atomically rejects a concurrent %s change during Flow creation",
    async (kind) => {
      const prepare = DB.prepare;
      let injected = false;
      DB.prepare = (sql: string) => {
        if (!injected && sql.startsWith("INSERT INTO flows")) {
          injected = true;
          DB.exec(
            kind === "offer"
              ? "UPDATE offers SET url='https://tracker.example/c/1' WHERE id=1"
              : kind === "domain"
                ? "UPDATE domains SET hostname='offer.example' WHERE id=1"
                : "UPDATE campaigns SET domain_id=NULL WHERE id=1",
          );
        }
        return prepare(sql);
      };
      expect((await call("flows", flow())).status).toBe(409);
      expect(DB.raw.prepare("SELECT id FROM flows").all()).toEqual([]);
    },
  );

  it("atomically rejects a concurrent new dependency during Offer editing", async () => {
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = (sql: string) => {
      if (!injected && sql.startsWith("UPDATE offers SET")) {
        injected = true;
        insertLive();
      }
      return prepare(sql);
    };
    expect(
      (await call("offers/1", { name: "External", status: "active", url: "https://tracker.example/c/1" }, "PUT"))
        .status,
    ).toBe(409);
    expect(DB.raw.prepare("SELECT url FROM offers WHERE id=1").get()).toEqual({ url: "https://offer.example/" });
  });

  it("retains paired health-page compatibility", async () => {
    expect((await call("flows", { name: "Paired", campaign_id: "1", offer_id: "2" })).status).toBe(201);
  });

  it.each(["daily_cap", "total_cap"])(
    "rejects enabled zero capacity %s without an alternative before activation or Offer editing",
    async (field) => {
      DB.exec(`UPDATE offers SET conversion_cap_enabled=1,${field}=0 WHERE id=1`);
      const response = await call("flows", flow());
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: expect.stringMatching(/zero capacity.*alternative/) });
      DB.exec("UPDATE offers SET conversion_cap_enabled=0 WHERE id=1");
      insertLive();
      expect(
        (
          await call(
            "offers/1",
            {
              name: "External",
              url: "https://offer.example/",
              status: "active",
              conversion_cap_enabled: 1,
              [field]: 0,
            },
            "PUT",
          )
        ).status,
      ).toBe(400);
    },
  );

  it.each(["paused", "archived", "DELETE"])(
    "preserves a second-level capacity alternative across %s",
    async (operation) => {
      insertLive();
      DB.exec(
        `INSERT INTO offers(id,name,url) VALUES(3,'Third','https://third.example'); UPDATE offers SET conversion_cap_enabled=1,total_cap=0,alternative_offer_id='2' WHERE id=1; UPDATE offers SET conversion_cap_enabled=1,daily_cap=0,alternative_offer_id='3',url='https://other.example' WHERE id=2`,
      );
      const response = await call(
        "offers/3",
        { name: "Third", url: "https://third.example", status: operation },
        operation === "DELETE" ? "DELETE" : "PUT",
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ error: expect.stringContaining("capacity alternative") });
      expect(DB.raw.prepare("SELECT status,archived_at FROM offers WHERE id=3").get()).toEqual({
        status: "active",
        archived_at: null,
      });
    },
  );

  it("bounds D1 bind parameters for twenty-four shared Offer dependencies", async () => {
    for (let id = 1; id <= 24; id++)
      DB.exec(
        `INSERT INTO flows(id,campaign_id,name,landing_offer_mode) VALUES(${id},'1','Shared ${id}','independent'); INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES(${id},1)`,
      );
    const prepare = DB.prepare;
    let parameterCount = 0;
    DB.prepare = (sql: string) => {
      const statement = prepare(sql);
      if (!sql.startsWith("UPDATE offers SET") && !sql.startsWith("UPDATE campaigns SET")) return statement;
      return {
        bind(...params: unknown[]) {
          parameterCount = Math.max(parameterCount, params.length);
          return statement.bind(...params);
        },
      };
    };
    expect(
      (await call("offers/1", { name: "Renamed", url: "https://external.example", status: "active" }, "PUT")).status,
    ).toBe(200);
    expect(parameterCount).toBeLessThanOrEqual(100);
    expect(
      (
        await call(
          "campaigns/1",
          { name: "Campaign", state: "active", default_offer_id: "1", domain_id: "1", flow_rotation: "random" },
          "PUT",
        )
      ).status,
    ).toBe(200);
    expect(parameterCount).toBeLessThanOrEqual(100);
    expect((await call("domains/1", { hostname: "new-domain.example" }, "PUT")).status).toBe(200);
  });
});
