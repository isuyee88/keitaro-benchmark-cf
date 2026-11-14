import { afterEach, describe, expect, it } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";

const databases: Awaited<ReturnType<typeof createTestD1>>[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

async function fixture(mode: "paired" | "independent" = "paired", setup = "") {
  const DB = await createTestD1();
  databases.push(DB);
  DB.exec(`INSERT INTO campaigns(id,name,default_offer_id) VALUES(1,'Capture','4');
    INSERT INTO landings(id,name,html) VALUES(3,'Used','<a href="{offer}">Continue</a>'),(7,'Unrelated','Unused');
    INSERT INTO offers(id,name,url) VALUES(4,'First','https://offer.example/'),(6,'Second','https://second.example/');
    INSERT INTO flows(id,campaign_id,name,landing_offer_mode,schema_revision)
      VALUES(2,'1','Capture','${mode}','55555555-5555-4555-8555-555555555555');
    INSERT INTO flow_schema_rows(id,flow_id,landing_id,offer_id,weight,position) VALUES(5,2,'3','4',100,0);
    INSERT INTO flow_landing_pool(id,flow_id,landing_id,weight,position) VALUES(8,2,3,100,0);
    INSERT INTO flow_offer_pool(id,flow_id,offer_id,weight,position) VALUES(9,2,4,100,0);`);
  if (setup) DB.exec(setup);
  DB.exec(`INSERT INTO progression_capture_deployments(id,resource_role,worker_version_id,worker_version_tag,release_message,evidence)
      VALUES('deployment','production','version','tag','message','deployment:local-test');
    INSERT INTO progression_capture_epochs(generation,resource_role,campaign_id,flow_id,deployment_id)
      VALUES('business:local-test','production','1','2','deployment');`);
  return DB;
}

function closed(DB: Awaited<ReturnType<typeof createTestD1>>) {
  return DB.raw.prepare("SELECT disabled_at FROM progression_capture_epochs").get().disabled_at !== null;
}

const defaultConsumers = [
  { name: "NULL row fields", setup: "UPDATE flow_schema_rows SET landing_id=NULL,offer_id=NULL WHERE id=5" },
  { name: "empty row fields", setup: "UPDATE flow_schema_rows SET landing_id='',offer_id='' WHERE id=5" },
  { name: "no rows", setup: "DELETE FROM flow_schema_rows WHERE id=5" },
  { name: "only zero-weight rows", setup: "UPDATE flow_schema_rows SET weight=0 WHERE id=5" },
  {
    name: "one inheriting row among explicit rows",
    setup: "INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight,position) VALUES(2,NULL,'',100,1)",
  },
];

describe("delivery graph mutation closes capture coverage without rewriting deployed migration 0044", () => {
  it.each([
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
    "UPDATE flows SET landing_id='7' WHERE id=2",
    "UPDATE flows SET offer_id='6' WHERE id=2",
    "UPDATE flows SET name='Display name',notes='Note' WHERE id=2",
    "UPDATE flows SET offer_selection=offer_selection WHERE id=2",
    "UPDATE flow_schema_rows SET weight=weight WHERE id=5",
    "UPDATE landings SET name='Display only' WHERE id=3",
    "UPDATE landings SET html='Unrelated update' WHERE id=7",
    "UPDATE flow_landing_pool SET weight=99 WHERE id=8",
    "UPDATE flow_offer_pool SET weight=99 WHERE id=9",
    "UPDATE campaigns SET default_offer_id='6' WHERE id=1",
  ])("leaves a paired epoch open for unrelated, no-op or overridden defaults: %s", async (sql) => {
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

  it.each(defaultConsumers)(
    "closes a paired epoch when the consumed Campaign default changes: $name",
    async ({ setup }) => {
      const DB = await fixture("paired", setup);
      DB.exec("UPDATE campaigns SET default_offer_id='6' WHERE id=1");
      expect(closed(DB)).toBe(true);
    },
  );
});

describe("capture boundaries follow only the effective delivery graph", () => {
  it.each(["landing_id='3'", "offer_id='4'"])(
    "ignores target-only edits on an unused zero-weight paired row: %s",
    async (change) => {
      const DB = await fixture(
        "paired",
        "INSERT INTO flow_schema_rows(id,flow_id,landing_id,offer_id,weight,position) VALUES(6,2,'7','6',0,1)",
      );
      DB.exec(`UPDATE flow_schema_rows SET ${change} WHERE id=6`);
      expect(closed(DB)).toBe(false);
    },
  );

  it.each(["weight=1", "position=-1"])(
    "closes when a zero-weight draft changes effective allocation or row identity: %s",
    async (change) => {
      const DB = await fixture(
        "paired",
        "INSERT INTO flow_schema_rows(id,flow_id,landing_id,offer_id,weight,position) VALUES(6,2,'7','6',0,1)",
      );
      DB.exec(`UPDATE flow_schema_rows SET ${change} WHERE id=6`);
      expect(closed(DB)).toBe(true);
    },
  );

  it.each([
    "UPDATE flows SET landing_id='3' WHERE id=2",
    "UPDATE flows SET offer_id='4' WHERE id=2",
    "UPDATE landings SET html='Unused default changed' WHERE id=7",
    "DELETE FROM landings WHERE id=7",
  ])("ignores unused independent parent defaults: %s", async (sql) => {
    const DB = await fixture("independent", "UPDATE flows SET landing_id='7',offer_id='6' WHERE id=2");
    DB.exec(sql);
    expect(closed(DB)).toBe(false);
  });

  it.each([
    "UPDATE flows SET landing_id='3' WHERE id=2",
    "UPDATE flows SET offer_id='4' WHERE id=2",
    "UPDATE landings SET html='Unused default changed' WHERE id=7",
    "DELETE FROM landings WHERE id=7",
  ])("ignores paired defaults overridden by every positive row: %s", async (sql) => {
    const DB = await fixture("paired", "UPDATE flows SET landing_id='7',offer_id='6' WHERE id=2");
    DB.exec(sql);
    expect(closed(DB)).toBe(false);
  });

  it.each([
    "UPDATE landings SET html='Unused zero-weight target changed' WHERE id=7",
    "DELETE FROM landings WHERE id=7",
  ])("ignores unused paired defaults and references in a zero-weight draft: %s", async (sql) => {
    const DB = await fixture(
      "paired",
      `UPDATE flows SET landing_id='7',offer_id='6' WHERE id=2;
        INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight,position) VALUES(2,'7','6',0,1)`,
    );
    DB.exec(sql);
    expect(closed(DB)).toBe(false);
  });

  it.each(
    defaultConsumers.flatMap((consumer) =>
      ["landing_id", "offer_id"].map((field) => ({ ...consumer, field, value: field === "landing_id" ? "3" : "4" })),
    ),
  )("closes when $name consumes the changed Flow $field", async ({ setup, field, value }) => {
    const DB = await fixture("paired", `UPDATE flows SET landing_id='7',offer_id='6' WHERE id=2;${setup}`);
    DB.exec(`UPDATE flows SET ${field}='${value}' WHERE id=2`);
    expect(closed(DB)).toBe(true);
  });

  it.each(
    defaultConsumers.flatMap((consumer) =>
      ["UPDATE landings SET html='Consumed default changed' WHERE id=7", "DELETE FROM landings WHERE id=7"].map(
        (mutation) => ({ ...consumer, mutation }),
      ),
    ),
  )("closes for a consumed Landing default with $name: $mutation", async ({ setup, mutation }) => {
    const DB = await fixture("paired", `UPDATE flows SET landing_id='7',offer_id='6' WHERE id=2;${setup}`);
    DB.exec(mutation);
    expect(closed(DB)).toBe(true);
  });
});
