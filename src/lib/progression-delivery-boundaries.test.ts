import { afterEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";

const databases: Awaited<ReturnType<typeof createTestD1>>[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

async function fixture(mode: "paired" | "independent" = "paired") {
  const DB = await createTestD1();
  databases.push(DB);
  DB.exec(`INSERT INTO campaigns(id,name,default_offer_id) VALUES(1,'Capture','4');
    INSERT INTO landings(id,name,html) VALUES(3,'Used','<a href="{offer}">Continue</a>'),(7,'Unrelated','Unused');
    INSERT INTO offers(id,name,url) VALUES(4,'First','https://offer.example/'),(6,'Second','https://second.example/');
    INSERT INTO flows(id,campaign_id,name,landing_offer_mode,schema_revision)
      VALUES(2,'1','Capture','${mode}','55555555-5555-4555-8555-555555555555');
    INSERT INTO flow_schema_rows(id,flow_id,landing_id,offer_id,weight,position) VALUES(5,2,'3','4',100,0);
    INSERT INTO flow_landing_pool(id,flow_id,landing_id,weight,position) VALUES(8,2,3,100,0);
    INSERT INTO flow_offer_pool(id,flow_id,offer_id,weight,position) VALUES(9,2,4,100,0);
    INSERT INTO progression_capture_deployments(id,resource_role,worker_version_id,worker_version_tag,release_message,evidence)
      VALUES('deployment','production','version','tag','message','deployment:local-test');
    INSERT INTO progression_capture_epochs(generation,resource_role,campaign_id,flow_id,deployment_id)
      VALUES('business:local-test','production','1','2','deployment');`);
  return DB;
}

function closed(DB: Awaited<ReturnType<typeof createTestD1>>) {
  return DB.raw.prepare("SELECT disabled_at FROM progression_capture_epochs").get().disabled_at !== null;
}

describe("delivery graph mutation closes capture coverage without rewriting deployed migration 0044", () => {
  it.each([
    "UPDATE flows SET landing_id='7' WHERE id=2",
    "UPDATE flows SET offer_id='6' WHERE id=2",
    "UPDATE flows SET offer_selection='after_click' WHERE id=2",
    "UPDATE flows SET schema_type='direct' WHERE id=2",
    "UPDATE flows SET direct_url='https://direct.example/' WHERE id=2",
    "UPDATE flow_schema_rows SET landing_id='7' WHERE id=5",
    "UPDATE flow_schema_rows SET offer_id='6' WHERE id=5",
    "UPDATE flow_schema_rows SET weight=99 WHERE id=5",
    "UPDATE flow_schema_rows SET position=1 WHERE id=5",
    "INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight,position) VALUES(2,'3','6',100,1)",
    "DELETE FROM flow_schema_rows WHERE id=5",
    "UPDATE landings SET html='Changed' WHERE id=3",
    "UPDATE landings SET url='https://landing.example/' WHERE id=3",
    "UPDATE landings SET redirect_type='meta' WHERE id=3",
    "UPDATE landings SET type='redirect' WHERE id=3",
    "UPDATE landings SET state='paused' WHERE id=3",
    "UPDATE landings SET archived_at='2026-11-14' WHERE id=3",
    "DELETE FROM landings WHERE id=3",
  ])("closes the paired epoch atomically: %s", async (sql) => {
    const DB = await fixture();
    DB.exec(sql);
    expect(closed(DB)).toBe(true);
  });

  it.each([
    "UPDATE flow_landing_pool SET landing_id=7 WHERE id=8",
    "UPDATE flow_landing_pool SET weight=99 WHERE id=8",
    "UPDATE flow_landing_pool SET position=1 WHERE id=8",
    "INSERT INTO flow_landing_pool(flow_id,landing_id,weight,position) VALUES(2,7,100,1)",
    "DELETE FROM flow_landing_pool WHERE id=8",
    "UPDATE flow_offer_pool SET offer_id=6 WHERE id=9",
    "UPDATE flow_offer_pool SET weight=99 WHERE id=9",
    "UPDATE flow_offer_pool SET position=1 WHERE id=9",
    "INSERT INTO flow_offer_pool(flow_id,offer_id,weight,position) VALUES(2,6,100,1)",
    "DELETE FROM flow_offer_pool WHERE id=9",
    "UPDATE landings SET html='Changed' WHERE id=3",
    "DELETE FROM landings WHERE id=3",
  ])("also preserves coverage boundaries for independent active pools: %s", async (sql) => {
    const DB = await fixture("independent");
    DB.exec(sql);
    expect(closed(DB)).toBe(true);
  });

  it.each([
    "UPDATE flows SET name='Display name',notes='Note' WHERE id=2",
    "UPDATE flows SET offer_selection=offer_selection WHERE id=2",
    "UPDATE flow_schema_rows SET weight=weight WHERE id=5",
    "UPDATE landings SET name='Display only' WHERE id=3",
    "UPDATE landings SET html='Unrelated update' WHERE id=7",
    "UPDATE flow_landing_pool SET weight=99 WHERE id=8",
    "UPDATE flow_offer_pool SET weight=99 WHERE id=9",
    "UPDATE campaigns SET default_offer_id='6' WHERE id=1",
  ])("leaves a paired epoch open for unrelated, no-op or inactive draft changes: %s", async (sql) => {
    const DB = await fixture();
    DB.exec(sql);
    expect(closed(DB)).toBe(false);
  });

  it("leaves independent capture open when only the inactive paired draft changes", async () => {
    const DB = await fixture("independent");
    DB.exec("UPDATE flow_schema_rows SET weight=99 WHERE id=5");
    expect(closed(DB)).toBe(false);
  });

  it("rolls capture closure back together with an aborted delivery edit", async () => {
    const DB = await fixture();
    DB.exec("BEGIN; UPDATE flow_schema_rows SET weight=99 WHERE id=5; ROLLBACK;");
    expect(closed(DB)).toBe(false);
    expect(DB.raw.prepare("SELECT weight FROM flow_schema_rows WHERE id=5").get().weight).toBe(100);
  });

  it.each(["row", "fallback"])("closes a paired epoch when the consumed Campaign default changes: %s", async (kind) => {
    const DB = await fixture();
    // Prepare the fallback dependency before this new admission boundary.
    DB.exec("DELETE FROM progression_capture_epochs");
    DB.exec(
      kind === "row"
        ? "UPDATE flow_schema_rows SET offer_id=NULL WHERE id=5"
        : "DELETE FROM flow_schema_rows WHERE id=5",
    );
    DB.exec(`INSERT INTO progression_capture_epochs(generation,resource_role,campaign_id,flow_id,deployment_id)
      VALUES('business:fallback','production','1','2','deployment')`);
    DB.exec("UPDATE campaigns SET default_offer_id='6' WHERE id=1");
    expect(closed(DB)).toBe(true);
  });
});
