import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { ENTITIES, listEntityPaged } from "../lib/entities";

describe("Flow membership snapshot", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  beforeEach(async () => {
    DB = await createTestD1();
    DB.raw.exec(`INSERT INTO campaigns(id,name) VALUES(1,'A'),(2,'B');
      INSERT INTO flows(id,campaign_id,name) VALUES(10,'1','Shared');
      INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('1','10'),('2','10');`);
  });
  afterEach(() => DB.close());

  it.each(["/api/admin/flows?campaign_id=2", "/api/admin/flows/10"])(
    "reads membership in the same snapshot as the Flow at %s",
    async (path) => {
      const batch = DB.batch;
      let changed = false;
      DB.batch = async (statements: unknown[]) => {
        const result = await batch(statements);
        if (!changed) {
          changed = true;
          DB.raw.exec("DELETE FROM campaign_flows WHERE campaign_id='2'");
        }
        return result;
      };
      const response = await adminRequest(path, {}, { DB });
      expect(response.status).toBe(200);
      const result = (await response.json()) as any;
      expect(result.row ?? result.rows[0]).toMatchObject({ id: "10", campaign_ids: ["1", "2"], campaign_count: 2 });
      if (result.rows) expect(result.total).toBe(1);
    },
  );

  it("uses the selected replica for both rows and membership", async () => {
    const replica = await createTestD1();
    replica.raw.exec(
      "INSERT INTO campaigns(id,name) VALUES(1,'A'); INSERT INTO flows(id,campaign_id,name) VALUES(10,'1','Old'); INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('1','10')",
    );
    DB.withSession = vi.fn(() => replica);
    try {
      const response = await adminRequest("/api/admin/flows", {}, { DB });
      const result = (await response.json()) as any;
      expect(result.rows[0]).toMatchObject({ name: "Old", campaign_ids: ["1"], campaign_count: 1 });
    } finally {
      replica.close();
    }
  });

  it("#486 campaign flow counts ride the same selected replica session as the list", async () => {
    // 主库上 Campaign 1 有可见 Flow（关联 f10 + 镜像 f40），副本上没有 Flow —— 投影必须读副本，
    // 否则会与列表行（副本的 name='Replica'）自相矛盾。
    const replica = await createTestD1();
    replica.raw.exec("INSERT INTO campaigns(id,name) VALUES(1,'Replica');");
    DB.withSession = vi.fn(() => replica);
    try {
      const response = await adminRequest("/api/admin/campaigns?include_flow_counts=1&limit=1", {}, { DB });
      expect(response.status).toBe(200);
      const result = (await response.json()) as any;
      expect(result.rows[0]).toMatchObject({ id: "1", name: "Replica", flow_count: 0 });
    } finally {
      replica.close();
    }
  });

  it("looks up each paged Flow membership using the flow_id index", () => {
    const query = listEntityPaged(ENTITIES.flows, 1, 0);
    const plan = DB.raw.prepare(`EXPLAIN QUERY PLAN ${query.sql}`).all(...query.params) as Array<{ detail: string }>;
    expect(plan.some((row) => /SEARCH .*idx_campaign_flows_flow \(flow_id=\?\)/.test(row.detail))).toBe(true);
    expect(plan.filter((row) => /SCAN (?:cf|any_cf|campaign_flows)\b/.test(row.detail))).toEqual([]);
  });
});
