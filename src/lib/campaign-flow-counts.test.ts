// campaign-flow-counts.test.ts —— #486 Campaigns 列表的 Flows 计数读取器语义。
//
// 计数必须与 flow-visibility.ts 的四读取器同源：Flow 对 Campaign C 可见 ⇔
//   ① (C, flow) 关联存在；或
//   ② Flow 全局无任何关联，且镜像列 flows.campaign_id = C。
// 关联存在的 Flow 忽略镜像列（哪怕镜像指向别的 Campaign）；archived Flow 不计；
// 真实 0 只来自成功查询（本文件验证数值，路由层的 unavailable/denied 契约见 admin-counts.test.ts）。
// 查询必须按当前页 Campaign ID 的有限批次（≤99 绑定变量/查），禁止全目录扫描。
import { describe, expect, it } from "vitest";

import { campaignFlowCountsQuery, nonNegativeCount, readCampaignFlowCounts } from "./entities";
import { createTestD1 } from "./testing/sqlite-d1";

async function seededDb() {
  const db = await createTestD1();
  db.raw.exec(`
    INSERT INTO campaigns(id,name) VALUES(1,'A'),(2,'B'),(3,'C'),(4,'D'),(5,'E');
    -- f10 shared by A and B through associations (mirror column names only A).
    -- f20 has an association with A but is archived -> never visible.
    -- f30: mirror column names B, but an association with C exists -> mirror ignored, C counts it.
    -- f40: no association anywhere, mirror column names A -> A counts it via fallback.
    -- f50/f60 belong only to campaign E, absent from the fetched page -> never counted for A..D.
    INSERT INTO flows(id,campaign_id,name) VALUES
      (10,'1','Shared AB'),(20,'1','Archived'),(30,'2','Mirror names B'),
      (40,'1','Mirror names A'),(50,'5','Outside E'),(60,'5','Outside E mirror');
    INSERT INTO campaign_flows(campaign_id,flow_id) VALUES
      ('1','10'),('2','10'),('1','20'),('3','30'),('5','50');
    UPDATE flows SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 20;
  `);
  return db;
}

describe("#486 readCampaignFlowCounts 可见性计数", () => {
  it("nonNegativeCount：只接受原生非负安全 number；字符串/空串/null/boolean/负/小数/越界整数拒绝", () => {
    expect(nonNegativeCount(0)).toBe(0);
    expect(nonNegativeCount(7)).toBe(7);
    expect(nonNegativeCount("0")).toBeNull();
    expect(nonNegativeCount(" 00 ")).toBeNull();
    expect(nonNegativeCount("7")).toBeNull();
    expect(nonNegativeCount(null)).toBeNull();
    expect(nonNegativeCount("")).toBeNull();
    expect(nonNegativeCount(false)).toBeNull();
    expect(nonNegativeCount(true)).toBeNull();
    expect(nonNegativeCount(-1)).toBeNull();
    expect(nonNegativeCount(1.5)).toBeNull();
    expect(nonNegativeCount("x")).toBeNull();
    expect(nonNegativeCount(9007199254740992)).toBeNull();
  });
  it("权威关联 + 镜像回退 + archived 排除 + 真实 0（同一成功查询）", async () => {
    const db = await seededDb();
    try {
      const counts = await readCampaignFlowCounts(db, [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }]);
      // A: f10(关联) + f40(全局无关联→镜像回退) = 2；f20 已归档不计。
      // B: f10(关联) = 1；f30 镜像指向 B 但已有关联 → 不可见（B 不得计 2）。
      // C: f30(关联) = 1。
      // D: 无任何关联或镜像 = 真实 0（成功查询返回值，而非查询失败）。
      expect(counts.get("1")).toBe(2);
      expect(counts.get("2")).toBe(1);
      expect(counts.get("3")).toBe(1);
      expect(counts.get("4")).toBe(0);
      expect(counts.size).toBe(4);
    } finally {
      db.close();
    }
  });

  it("页外 Campaign 的目录条目不泄漏进当前页计数（有限批次）", async () => {
    const db = await seededDb();
    try {
      const counts = await readCampaignFlowCounts(db, [{ id: "1" }, { id: "2" }]);
      expect(counts.get("1")).toBe(2);
      expect(counts.get("2")).toBe(1);
      expect(counts.get("5")).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it("空页返回空 Map，不做任何查询", async () => {
    const db = await seededDb();
    try {
      expect(await readCampaignFlowCounts(db, [])).toEqual(new Map());
    } finally {
      db.close();
    }
  });

  it("按 campaign_id 主键/反向索引查找，any_cf 为同类型 flow_id 点查，不扫描 flows 或 campaign_flows", async () => {
    const db = await seededDb();
    try {
      const query = campaignFlowCountsQuery(["1", "2"]);
      expect(query).not.toBeNull();
      const plan = db.raw.prepare(`EXPLAIN QUERY PLAN ${query!.sql}`).all(...query!.params) as Array<{
        detail: string;
      }>;
      const details = plan.map((row) => row.detail).join("\n");
      // 关联支路主键 + 镜像反查都必须 SEARCH；反查须是同类型 (flow_id=?) 点查（隐式 CAST 会退化 SCAN）。
      expect(details).toMatch(
        /SEARCH cf USING (?:INDEX|COVERING INDEX) sqlite_autoindex_campaign_flows_1 \(campaign_id=\?\)/,
      );
      expect(details).toMatch(/SEARCH any_cf USING (?:INDEX|COVERING INDEX) idx_campaign_flows_flow \(flow_id=\?\)/);
      // flows 只允许按主键/索引点查（关联支路 JOIN 主键、镜像支路 campaign_id 索引），禁止全表扫描。
      expect(details).toMatch(/SEARCH (?:f|flows) USING (?:INTEGER PRIMARY KEY|INDEX|COVERING INDEX)/);
      expect(details).not.toMatch(/SCAN (?:cf|any_cf|campaign_flows)\b/);
      expect(details).not.toMatch(/SCAN (?:f|flows)\b/);
    } finally {
      db.close();
    }
  });

  it("页外无关目录增长（98→9998，含页外 campaign_flows 关联）不改变计数，查询持续走索引点查", async () => {
    const pageIds = [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }];
    const seed = (db: Awaited<ReturnType<typeof createTestD1>>, outside: number) => {
      db.raw.exec(`
        INSERT INTO campaigns(id,name) VALUES(1,'A'),(2,'B'),(3,'C'),(4,'D'),(900,'Outside');
        INSERT INTO flows(id,campaign_id,name) VALUES
          (10,'1','Shared AB'),(20,'1','Archived'),(30,'2','Mirror names B'),(40,'1','Mirror names A');
        INSERT INTO campaign_flows(campaign_id,flow_id) VALUES('1','10'),('2','10'),('1','20'),('3','30');
        UPDATE flows SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = 20;
      `);
      if (outside > 0) {
        // 页外目录：flows 与 campaign_flows 关联同时增长（评审关注两个表的增长路径）。
        db.raw.exec(`
          WITH RECURSIVE s(x) AS (SELECT 2000 UNION ALL SELECT x + 1 FROM s WHERE x < ${2000 + outside - 1})
          INSERT INTO flows(id,campaign_id,name) SELECT x, '900', 'Outside ' || x FROM s;
          WITH RECURSIVE s(x) AS (SELECT 2000 UNION ALL SELECT x + 1 FROM s WHERE x < ${2000 + outside - 1})
          INSERT INTO campaign_flows(campaign_id,flow_id) SELECT '900', x FROM s;
        `);
      }
    };
    const small = await createTestD1();
    seed(small, 98);
    const large = await createTestD1();
    seed(large, 9998);
    try {
      const smallCounts = await readCampaignFlowCounts(small, pageIds);
      const largeCounts = await readCampaignFlowCounts(large, pageIds);
      // 页外两表增长不改变页内计数（2/1/1/0 不变）。
      for (const id of ["1", "2", "3", "4"]) {
        expect(largeCounts.get(id)).toBe(smallCounts.get(id));
      }
      expect(largeCounts.get("1")).toBe(2);
      expect(largeCounts.get("2")).toBe(1);
      expect(largeCounts.get("3")).toBe(1);
      expect(largeCounts.get("4")).toBe(0);
      const query = campaignFlowCountsQuery(["1", "2", "3", "4"]);
      const plan = large.raw.prepare(`EXPLAIN QUERY PLAN ${query!.sql}`).all(...query!.params) as Array<{
        detail: string;
      }>;
      const details = plan.map((row) => row.detail).join("\n");
      // 页外关联增长下反查仍是 flow_id 点查，无 flows/campaign_flows SCAN。
      expect(details).toMatch(/SEARCH any_cf USING (?:INDEX|COVERING INDEX) idx_campaign_flows_flow \(flow_id=\?\)/);
      expect(details).not.toMatch(/SCAN (?:f|flows)\b/);
      expect(details).not.toMatch(/SCAN (?:cf|any_cf|campaign_flows)\b/);
    } finally {
      small.close();
      large.close();
    }
  });
});
