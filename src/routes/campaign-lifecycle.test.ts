import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { adminRequest } from "../lib/testing/admin-request";
import { attachFlows } from "../lib/campaign-flows";

describe("Campaign activation and routing integrity", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
    DB.raw.exec(
      "INSERT INTO offers(id,name,url) VALUES(1,'Offer','https://offer.test'); INSERT INTO campaigns(id,name,state,default_offer_id) VALUES(1,'Campaign','inactive','1'); INSERT INTO flows(id,campaign_id,name,offer_id) VALUES(1,'1','Flow','1')",
    );
  });
  afterEach(() => DB.close());
  const call = (body: unknown, id?: string) =>
    adminRequest(
      `/api/admin/campaigns${id ? `/${id}` : ""}`,
      { method: id ? "PUT" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      { DB, DOMAIN_CONFIG_CACHE: { get: vi.fn(), put: vi.fn(), delete: vi.fn() } },
    );

  it("creates an empty Campaign as an inactive draft and rejects explicit empty activation", async () => {
    const draft = await call({ name: "Draft" });
    expect(draft.status).toBe(201);
    expect(await draft.json()).toMatchObject({ row: { state: "inactive" } });
    expect((await call({ name: "Invalid", state: "active" })).status).toBe(400);
    expect((await call({ name: "Valid", state: "active", default_offer_id: "1" })).status).toBe(201);
  });

  it("rejects reactivation after a target was disabled while its Campaign was inactive", async () => {
    DB.raw.exec("UPDATE offers SET status='paused' WHERE id=1");
    const response = await call({ name: "Campaign", state: "active", default_offer_id: "1" }, "1");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringMatching(/offer|target/i) });
    expect(DB.raw.prepare("SELECT state FROM campaigns WHERE id=1").get()).toEqual({ state: "inactive" });
  });

  it.each(["999", "2"])("rejects active default Offer replacement with unusable target %s", async (id) => {
    DB.raw.exec(
      "UPDATE campaigns SET state='active' WHERE id=1; INSERT INTO offers(id,name,url,status) VALUES(2,'Paused','https://paused.test','paused')",
    );
    expect((await call({ name: "Campaign", state: "active", default_offer_id: id }, "1")).status).toBe(400);
  });

  it("allows an active Direct Flow without requiring an unused Campaign default", async () => {
    DB.raw.exec("UPDATE flows SET offer_id=NULL,direct_url='https://direct.test' WHERE id=1");
    expect((await call({ name: "Campaign", state: "active" }, "1")).status).toBe(200);
  });

  // Candidate Flow set is the shared association rule, not `flows.campaign_id`. Enumerating by the
  // mirror made Campaign 2 — whose only route is a Flow shared in from Campaign 1 — look routeless,
  // so activation was refused even though the click path resolves that Flow for Campaign 2.
  it("counts a shared Flow toward a Campaign the mirror column does not name", async () => {
    DB.raw.exec("INSERT INTO campaigns(id,name,state,default_offer_id) VALUES(2,'Second','inactive',NULL)");
    DB.raw.exec("UPDATE flows SET is_default=1 WHERE id=1");
    await attachFlows(DB, "1", ["1", "2"]);
    // Both Campaigns now hold the Flow; the mirror still names only Campaign 1.
    expect(DB.raw.prepare("SELECT campaign_id FROM flows WHERE id=1").get()).toEqual({ campaign_id: "1" });
    expect((await call({ name: "Second", state: "active" }, "2")).status).toBe(200);
  });

  it.each(["target", "flow"])("guards concurrent %s changes inside Campaign activation", async (kind) => {
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("UPDATE campaigns SET")) {
        injected = true;
        DB.raw.exec(
          kind === "target"
            ? "UPDATE offers SET status='paused' WHERE id=1"
            : "INSERT INTO flows(id,campaign_id,name,offer_id) VALUES(2,'1','Concurrent','999')",
        );
      }
      return prepare(sql);
    }) as typeof DB.prepare;
    expect((await call({ name: "Campaign", state: "active", default_offer_id: "1" }, "1")).status).toBe(409);
    expect(DB.raw.prepare("SELECT state FROM campaigns WHERE id=1").get()).toEqual({ state: "inactive" });
  });

  it("restores a Campaign as inactive before validated reactivation", async () => {
    DB.raw.exec(
      "UPDATE campaigns SET state='active',archived_at='2026-11-01' WHERE id=1; UPDATE offers SET status='paused' WHERE id=1",
    );
    const result = await adminRequest(
      "/api/admin/archive/campaigns/1/restore",
      { method: "POST" },
      { DB, DOMAIN_CONFIG_CACHE: { get: vi.fn(), put: vi.fn(), delete: vi.fn() } },
    );
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ row: { state: "inactive" } });
  });

  it("rejects independent Landing content without a controlled CTA", async () => {
    DB.raw.exec(
      "UPDATE flows SET landing_offer_mode='independent' WHERE id=1; INSERT INTO landings(id,name,html) VALUES(1,'Bad','<p>No CTA</p>'); INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES('1','1'); INSERT INTO flow_landing_pool(flow_id,landing_id) VALUES('1','1')",
    );
    const response = await call({ name: "Campaign", state: "active" }, "1");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("CTA") });
  });

  it("atomically checks independent Landing content captured during activation", async () => {
    DB.raw.exec(
      "UPDATE flows SET landing_offer_mode='independent' WHERE id=1; INSERT INTO landings(id,name,html) VALUES(1,'Landing','<a href=\"{offer}\">Buy</a>'); INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES('1','1'); INSERT INTO flow_landing_pool(flow_id,landing_id) VALUES('1','1')",
    );
    const prepare = DB.prepare;
    let injected = false;
    DB.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("UPDATE campaigns SET")) {
        injected = true;
        DB.raw.exec("UPDATE landings SET html='<p>No CTA</p>' WHERE id=1");
      }
      return prepare(sql);
    }) as typeof DB.prepare;
    expect((await call({ name: "Campaign", state: "active" }, "1")).status).toBe(409);
  });
});
