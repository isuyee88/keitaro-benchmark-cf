import { describe, expect, it } from "vitest";

import { flowRowColumns } from "./flow-visibility";
import { createTestD1 } from "./testing/sqlite-d1";

// `SELECT f.*, COALESCE(cf.weight, f.weight) AS weight, …` produced two columns named `weight`
// (and four more duplicated names). SQLite resolves a bare duplicate name at SQL level to the
// FIRST occurrence — the Flow row's mirror value — while node:sqlite's JS row objects take the
// LAST (the alias). So a JS-level assertion cannot see the defect: the row object looked correct
// even when the SQL semantics were wrong. This test pins the invariant directly — the projection
// must emit exactly one column per name — which holds regardless of which engine resolves what.
describe("flow row projection", () => {
  const columnsOf = async (select: string) => {
    const db = await createTestD1();
    const statement = db.raw.prepare(select);
    const names = (statement.columns() as Array<{ name: string }>).map((column) => column.name);
    db.close();
    return names;
  };

  it("emits no duplicate column names", async () => {
    const names = await columnsOf(
      `SELECT ${flowRowColumns()} FROM flows f
       LEFT JOIN campaign_flows cf ON cf.flow_id = f.id AND cf.campaign_id = '1'
       WHERE f.id = '1'`,
    );
    expect(names.length).toBe(new Set(names).size);
  });

  it("covers every flows column exactly once", async () => {
    const db = await createTestD1();
    const table = (db.raw.prepare("SELECT name FROM pragma_table_info('flows')").all() as Array<{ name: string }>).map(
      (row) => row.name,
    );
    db.close();
    const names = await columnsOf(
      `SELECT ${flowRowColumns()} FROM flows f
       LEFT JOIN campaign_flows cf ON cf.flow_id = f.id AND cf.campaign_id = '1'
       WHERE f.id = '1'`,
    );
    expect([...names].sort()).toEqual([...table].sort());
  });

  it("takes the five routing columns from the association, not the Flow row", async () => {
    const db = await createTestD1();
    db.raw.exec(`
      INSERT INTO campaigns(id,name) VALUES(1,'One');
      INSERT INTO flows(id,campaign_id,name,weight,position,is_default,state,collect_clicks)
        VALUES(10,'1','Flow',100,0,0,'active',1);
      INSERT INTO campaign_flows(campaign_id,flow_id,weight,position,is_default,state,collect_clicks)
        VALUES('1','10',25,7,2,'inactive',0);
    `);
    const row = db.raw
      .prepare(
        `SELECT ${flowRowColumns()} FROM flows f
         LEFT JOIN campaign_flows cf ON cf.flow_id = f.id AND cf.campaign_id = '1'
         WHERE f.id = '10'`,
      )
      .get();
    db.close();
    expect(row).toMatchObject({ weight: 25, position: 7, is_default: 2, state: "inactive", collect_clicks: 0 });
  });
});
