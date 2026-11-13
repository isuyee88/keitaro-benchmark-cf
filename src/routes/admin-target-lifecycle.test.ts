import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { signJwt } from "../lib/jwt";

let db: Awaited<ReturnType<typeof createTestD1>>;
const secret = "target-lifecycle-admin-secret-000000";
beforeEach(async () => {
  db = await createTestD1();
  db.exec(`INSERT INTO offers(id,name,url) VALUES(1,'Offer','https://offer.example'),(2,'Other','https://other.example');
    INSERT INTO landings(id,name,html) VALUES(1,'Landing','<p>Landing</p>');
    INSERT INTO campaigns(id,name,default_offer_id) VALUES(1,'Campaign','2');
    INSERT INTO flows(id,campaign_id,name) VALUES(1,'1','Flow');`);
});
afterEach(() => db.close());
async function request(entity: "offers" | "landings", method: "PUT" | "DELETE", extra: Record<string, unknown> = {}) {
  const { token } = await signJwt("admin", secret);
  const body =
    entity === "offers"
      ? { name: "Offer", url: "https://offer.example", status: "paused", ...extra }
      : { name: "Landing", state: "paused", ...extra };
  return app.request(
    `/api/admin/${entity}/1`,
    {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      ...(method === "PUT" ? { body: JSON.stringify(body) } : {}),
    },
    {
      DB: db,
      ADMIN_JWT_SECRET: secret,
      DOMAIN_CONFIG_CACHE: { get: async () => null, put: vi.fn(), delete: vi.fn() },
    } as never,
  );
}

describe("atomic target lifecycle protection", () => {
  it.each(["top", "row", "independent"])(
    "protects effective %s Offer and Landing targets from disable and archive",
    async (kind) => {
      if (kind === "top") db.exec("UPDATE flows SET offer_id='1',landing_id='1' WHERE id=1");
      else if (kind === "row")
        db.exec("INSERT INTO flow_schema_rows(flow_id,offer_id,landing_id,weight) VALUES('1','1','1',100)");
      else
        db.exec(
          "UPDATE flows SET landing_offer_mode='independent' WHERE id=1; INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES('1','1'); INSERT INTO flow_landing_pool(flow_id,landing_id) VALUES('1','1')",
        );
      for (const entity of ["offers", "landings"] as const)
        for (const method of ["PUT", "DELETE"] as const) {
          const response = await request(entity, method);
          expect(response.status).toBe(409);
          expect(await response.json()).toMatchObject({ references: [{ campaignId: "1", flowId: "1" }] });
        }
      expect(await db.prepare("SELECT status,archived_at FROM offers WHERE id=1").first()).toMatchObject({
        status: "active",
        archived_at: null,
      });
      expect(await db.prepare("SELECT state,archived_at FROM landings WHERE id=1").first()).toMatchObject({
        state: "active",
        archived_at: null,
      });
    },
  );

  it("protects an effective Campaign-default fallback but ignores one fully replaced by its Default Flow", async () => {
    db.exec("UPDATE campaigns SET default_offer_id='1' WHERE id=1");
    expect((await request("offers", "PUT")).status).toBe(409);
    db.exec("UPDATE flows SET is_default=1,offer_id='2' WHERE id=1");
    expect((await request("offers", "PUT")).status).toBe(200);
  });

  it.each(["flow-inactive", "campaign-inactive", "zero-row", "direct", "action", "overridden-top"])(
    "permits lifecycle changes for noneffective references: %s",
    async (kind) => {
      db.exec("UPDATE flows SET offer_id='1' WHERE id=1");
      if (kind === "flow-inactive") db.exec("UPDATE flows SET state='inactive' WHERE id=1");
      if (kind === "campaign-inactive") db.exec("UPDATE campaigns SET state='inactive' WHERE id=1");
      if (kind === "zero-row")
        db.exec(
          "UPDATE flows SET offer_id='2' WHERE id=1; INSERT INTO flow_schema_rows(flow_id,offer_id,weight) VALUES('1','1',0)",
        );
      if (kind === "direct") db.exec("UPDATE flows SET direct_url='https://direct.example' WHERE id=1");
      if (kind === "action") db.exec("UPDATE flows SET action_type='show_text' WHERE id=1");
      if (kind === "overridden-top")
        db.exec("INSERT INTO flow_schema_rows(flow_id,offer_id,weight) VALUES('1','2',100)");
      expect((await request("offers", "DELETE")).status).toBe(200);
    },
  );

  it("allows metadata-only updates to targets in live use", async () => {
    db.exec("UPDATE flows SET offer_id='1',landing_id='1' WHERE id=1");
    expect((await request("offers", "PUT", { status: "active", name: "Renamed" })).status).toBe(200);
    expect((await request("landings", "PUT", { state: "active", name: "Renamed" })).status).toBe(200);
  });

  it("keeps active independent Landing content executable across edits", async () => {
    db.exec(
      "UPDATE campaigns SET state='active' WHERE id=1; UPDATE flows SET landing_offer_mode='independent' WHERE id=1; INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES('1','1'); INSERT INTO flow_landing_pool(flow_id,landing_id) VALUES('1','1'); UPDATE landings SET html='<a href=\"{offer}\">Buy</a>' WHERE id=1",
    );
    const invalid = await request("landings", "PUT", { state: "active", html: "<p>broken</p>" });
    expect(invalid.status).toBe(400);
    expect(await db.prepare("SELECT html FROM landings WHERE id=1").first()).toMatchObject({
      html: '<a href="{offer}">Buy</a>',
    });
    const valid = await request("landings", "PUT", {
      state: "active",
      html: '<main><a href="{offer}">Continue</a></main>',
    });
    expect(valid.status).toBe(200);
    const invalidType = await request("landings", "PUT", { state: "active", type: "redirect" });
    expect(invalidType.status).toBe(400);
  });

  it("guards a concurrent independent dependency before removing Landing CTA", async () => {
    db.exec("UPDATE landings SET html='<a href=\"{offer}\">Buy</a>' WHERE id=1");
    const prepare = db.prepare;
    let injected = false;
    db.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("UPDATE landings SET")) {
        injected = true;
        db.raw.exec(
          "UPDATE flows SET landing_offer_mode='independent' WHERE id=1; INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES('1','1'); INSERT INTO flow_landing_pool(flow_id,landing_id) VALUES('1','1')",
        );
      }
      return prepare(sql);
    }) as typeof db.prepare;
    expect((await request("landings", "PUT", { state: "active", html: "<p>Broken</p>" })).status).toBe(409);
    expect(await db.prepare("SELECT html FROM landings WHERE id=1").first()).toMatchObject({
      html: '<a href="{offer}">Buy</a>',
    });
  });

  it("checks a newly introduced Flow reference inside the state-changing statement", async () => {
    db.exec("UPDATE flows SET offer_id='2' WHERE id=1");
    const prepare = db.prepare;
    let injected = false;
    db.prepare = ((sql: string) => {
      if (!injected && sql.startsWith("UPDATE offers SET") && sql.includes("NOT EXISTS")) {
        injected = true;
        db.exec("INSERT INTO flows(id,campaign_id,name,offer_id) VALUES(9,'1','Concurrent Flow','1')");
      }
      return prepare(sql);
    }) as typeof db.prepare;
    const response = await request("offers", "PUT");
    expect(injected).toBe(true);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ references: [{ campaignId: "1", flowId: "9" }] });
    expect(await prepare("SELECT status FROM offers WHERE id=1").first()).toMatchObject({ status: "active" });
  });

  it("does not disable a currently used Landing through the archived state field", async () => {
    db.exec("UPDATE flows SET offer_id='2',landing_id='1' WHERE id=1");
    expect((await request("landings", "PUT", { state: "archived" })).status).toBe(409);
  });

  it("permits metadata repair on already paused legacy objects without changing their availability", async () => {
    db.exec(
      "UPDATE flows SET offer_id='1',landing_id='1' WHERE id=1; UPDATE offers SET status='paused' WHERE id=1; UPDATE landings SET state='paused' WHERE id=1",
    );
    expect((await request("offers", "PUT", { name: "Metadata repair" })).status).toBe(200);
    expect((await request("landings", "PUT", { name: "Metadata repair" })).status).toBe(200);
  });

  it("protects a zero-weight Regular Flow when Campaign random rotation can still select it", async () => {
    db.exec(
      "UPDATE campaigns SET flow_rotation='random' WHERE id=1; UPDATE flows SET weight=0,offer_id='1' WHERE id=1",
    );
    expect((await request("offers", "DELETE")).status).toBe(409);
  });

  it.each([
    ["sequential", null],
    ["weighted", "s"],
    ["weighted", "sl"],
    ["weighted", "slo"],
    ["weighted", null],
  ])("protects zero-weight active references for %s rotation and %s binding", async (rotation, binding) => {
    db.raw.prepare("UPDATE campaigns SET flow_rotation=?,bind_visitors=? WHERE id=1").run(rotation, binding);
    db.exec("UPDATE flows SET weight=0,offer_id='1',landing_id='1' WHERE id=1");
    for (const entity of ["offers", "landings"] as const)
      for (const method of ["PUT", "DELETE"] as const) {
        const response = await request(entity, method);
        expect(response.status).toBe(409);
        expect(await response.json()).toMatchObject({ references: [{ campaignId: "1", flowId: "1" }] });
      }
    db.exec("UPDATE flows SET state='inactive' WHERE id=1");
    expect((await request("offers", "PUT")).status).toBe(200);
    expect((await request("landings", "DELETE")).status).toBe(200);
  });
});
