#!/usr/bin/env node
// ops/scripts/dev/campaign-flows-rollback-drill.test.mjs —— 0063 回滚演练的判据单元测试。
//
// 演练本体是 SQL 层的，不部署、不碰远程：把 0001..0062 应用进内存库、按迁移前形状播种，
// 记录迁移前答案；应用 0063 后执行一次真实发布形态的操作集（共享 / per-Campaign 覆盖 /
// Flow 路由编辑传播 / detach / 镜像重算），再分别用共享读路径与回滚后的 legacy 读路径求值。
//
// 这里钉的是判据，不是脚本输出：回滚后 ① 任何 Campaign 不得失去全部路由；② 仍可见的 Flow
// 不得出现文档未记载的路由变化；③ 不得出现既无关联也非镜像解释的凭空可见 Flow。
// runbook §5 引用了本测试的结论，改动其中之一必须同步另一个。
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const MIGRATIONS = join(ROOT, "migrations");
const CAMPAIGNS = ["1", "2"];
const MIRROR = `UPDATE flows SET campaign_id = (
  SELECT campaign_id FROM campaign_flows WHERE flow_id = ?
  ORDER BY CAST(campaign_id AS INTEGER), campaign_id LIMIT 1
) WHERE id = ?`;

const routing = ({ kind, weight, position, state }) =>
  `CAST(f.id AS TEXT) AS flowId, ${kind} AS kind, ${weight} AS weight, ${position} AS position,
   ${state} AS state, f.landing_offer_mode AS mode, COALESCE(NULLIF(f.offer_id,''),'') AS offerId`;
const WHERE = `f.archived_at IS NULL AND c.state='active' AND c.archived_at IS NULL
  AND COALESCE(f.direct_url,'')='' AND COALESCE(f.action_type,'')=''`;
// Pre-0063 click path, which is also what a code rollback restores: one owner per Flow.
const LEGACY = `SELECT ${routing({ kind: "f.is_default", weight: "f.weight", position: "f.position", state: "f.state" })}
  FROM flows f JOIN campaigns c ON CAST(c.id AS TEXT)=CAST(f.campaign_id AS TEXT)
  WHERE ${WHERE} AND f.state='active' AND CAST(f.campaign_id AS TEXT)=$campaign
  ORDER BY CAST(f.id AS TEXT)`;
// Shared model: the association is authoritative, the Flow row is a fallback while unassociated.
const SHARED = `SELECT ${routing({
  kind: "COALESCE(cf.is_default,f.is_default)",
  weight: "COALESCE(cf.weight,f.weight)",
  position: "COALESCE(cf.position,f.position)",
  state: "CASE WHEN cf.flow_id IS NULL THEN f.state WHEN cf.state='active' THEN f.state ELSE 'inactive' END",
})}
  FROM flows f
  JOIN campaigns c ON CAST(c.id AS TEXT)=$campaign
  LEFT JOIN campaign_flows cf ON cf.flow_id=f.id AND cf.campaign_id=$campaign
  WHERE ${WHERE} AND (cf.flow_id IS NOT NULL
    OR (f.state='active' AND CAST(f.campaign_id AS TEXT)=CAST(c.id AS TEXT)
        AND NOT EXISTS (SELECT 1 FROM campaign_flows x WHERE x.flow_id=f.id)))
  ORDER BY CAST(f.id AS TEXT)`;

function seeded() {
  const all = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const migration = all.find((f) => f.startsWith("0063"));
  const db = new DatabaseSync(":memory:");
  for (const f of all.filter((x) => x < "0063")) db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
  db.exec(`
    INSERT INTO domains(id,hostname,status) VALUES(1,'lp.test','active');
    INSERT INTO offers(id,name,url) VALUES(1,'O1','https://o1.test/x'),(2,'O2','https://o2.test/x'),(3,'O3','https://o3.test/x');
    INSERT INTO campaigns(id,name,state,default_offer_id,domain_id) VALUES(1,'C1','active','1','1'),(2,'C2','active','1','1');
    INSERT INTO flows(id,campaign_id,name,state,is_default,weight,position,landing_offer_mode,offer_id,offer_selection,schema_revision,runtime_revision)
      VALUES (10,'1','Default C1','active',1,100,1,'paired','1','after_click','s1','r1'),
             (11,'1','Weighted C1','active',0,40,2,'paired','2','after_click','s1','r1'),
             (20,'2','Default C2','active',1,100,1,'paired','1','after_click','s1','r1'),
             (21,'2','Regular C2','active',0,30,2,'paired','3','after_click','s1','r1');
  `);
  return { db, migration };
}

const snapshot = (db, sql) => Object.fromEntries(CAMPAIGNS.map((cid) => [cid, db.prepare(sql).all({ campaign: cid })]));
const byId = (rows) => new Map(rows.map((r) => [r.flowId, r]));
const shape = (r) => `${r.flowId} kind=${r.kind} w=${r.weight} p=${r.position} ${r.state}`;

/** Apply a release under the shared model: share, override, edit, detach, then recompute mirrors. */
function release(db, migration) {
  db.exec(readFileSync(join(MIGRATIONS, migration), "utf8"));
  db.exec(`
    INSERT INTO campaign_flows(campaign_id, flow_id, weight, position, is_default, state, collect_clicks)
      VALUES ('2','11',40,2,0,'active',1) ON CONFLICT(campaign_id, flow_id) DO NOTHING;
    UPDATE campaign_flows SET weight=25, position=4, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
      WHERE flow_id='11' AND campaign_id='2';
    UPDATE flows SET weight=60, updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id='10';
    UPDATE campaign_flows SET weight=60 WHERE flow_id='10' AND weight=100;
    DELETE FROM campaign_flows WHERE campaign_id='2' AND flow_id='21';
  `);
  for (const flowId of ["10", "11", "20", "21"]) db.prepare(MIRROR).run(flowId, flowId);
}

/** Classify shared-vs-rolled-back differences against what runbook §1/§6 documents. */
function classify({ db, shared, rolledBack }) {
  const failures = [];
  const documented = [];
  // Mirror consistency over the operations the release performed. A Flow with no association must
  // have left `flows.campaign_id` NULL: rule ② reads that column for unassociated Flows, so a stale
  // value makes the old code serve a Flow that was detached — the P0 `detachFlow`'s atomic batch
  // exists to prevent. Comparing the two read paths cannot see this (both agree, and both are wrong
  // for the shared model's intent), so it has to be checked against the associations directly.
  for (const row of db.prepare("SELECT id, campaign_id FROM flows ORDER BY id").all()) {
    const associated = db.prepare("SELECT COUNT(*) AS n FROM campaign_flows WHERE flow_id = ?").get(String(row.id)).n;
    if (Number(associated) === 0 && row.campaign_id !== null)
      failures.push({
        flowId: String(row.id),
        reason: "mirror names a Campaign but the Flow has no association",
        mirror: row.campaign_id,
      });
  }
  for (const cid of CAMPAIGNS) {
    const live = byId(shared[cid]);
    const after = byId(rolledBack[cid]);
    if (live.size > 0 && after.size === 0) {
      failures.push({ campaign: cid, reason: "campaign loses all routing after rollback" });
      continue;
    }
    for (const [flowId, row] of live) {
      const rolled = after.get(flowId);
      if (!rolled) {
        const mirror = String(db.prepare("SELECT campaign_id FROM flows WHERE id = ?").get(flowId)?.campaign_id ?? "");
        if (mirror === cid)
          failures.push({
            campaign: cid,
            flowId,
            reason: "visible under shared model but the mirror still names this Campaign",
          });
        else documented.push({ campaign: cid, flowId, effect: "multi-Campaign Flow drops to the mirror's owner" });
        continue;
      }
      if (shape(row) === shape(rolled)) continue;
      const entry = { campaign: cid, flowId, shared: shape(row), rolledBack: shape(rolled) };
      if (cid === "2" && flowId === "11")
        documented.push({
          ...entry,
          effect: "per-Campaign override reverts to the Flow row (old code ignores associations)",
        });
      else failures.push({ ...entry, reason: "routing changed at rollback beyond the documented override revert" });
    }
    for (const flowId of after.keys())
      if (!live.has(flowId))
        failures.push({ campaign: cid, flowId, reason: "Flow appears after rollback with no shared-model visibility" });
  }
  return { failures, documented };
}

function drill() {
  const { db, migration } = seeded();
  const preMigration = snapshot(db, LEGACY);
  release(db, migration);
  const shared = snapshot(db, SHARED);
  const rolledBack = snapshot(db, LEGACY);
  return { db, migration, preMigration, shared, rolledBack, ...classify({ db, shared, rolledBack }) };
}

test("rollback drill: the runbook's 'leave the data alone' claim holds", () => {
  const { failures, documented, shared, rolledBack, db } = drill();
  assert.deepEqual(failures, []);
  // The only documented degradation: Flow 11 gained a second association, so old code sees it
  // exactly once — under the Campaign the mirror names (C1).
  assert.deepEqual(
    documented.map((d) => `${d.campaign}/${d.flowId}`),
    ["2/11"],
  );
  assert.equal(String(db.prepare("SELECT campaign_id FROM flows WHERE id = 11").get().campaign_id), "1");
  // C1 is untouched: every Flow it served before the release still routes identically after rollback.
  assert.deepEqual(rolledBack["1"].map(shape), shared["1"].map(shape));
  // C2 keeps its own Flow, so it never loses routing.
  assert.equal(rolledBack["2"].length, 1);
});

test("drill fixture is the pre-migration shape the migration expects", () => {
  const { preMigration, migration } = drill();
  assert.equal(migration, "0063_campaign_flows.sql");
  assert.deepEqual(preMigration["1"].map(shape), ["10 kind=1 w=100 p=1 active", "11 kind=0 w=40 p=2 active"]);
  assert.deepEqual(preMigration["2"].map(shape), ["20 kind=1 w=100 p=1 active", "21 kind=0 w=30 p=2 active"]);
});

// Load-bearing: the drill must be able to fail. A Flow that lost its only association while its
// mirror kept naming a Campaign is invisible to a read-path diff — both the shared and the legacy
// query serve it, they simply disagree about why — but it is exactly the P0 that `detachFlow`'s
// DELETE + mirror recompute batch exists to prevent. The drill checks associations directly so it
// still catches it.
test("drill detects a stale mirror (no recompute) on an unassociated Flow", () => {
  const { db, migration } = seeded();
  release(db, migration);
  db.prepare("UPDATE flows SET campaign_id = '2' WHERE id = 21").run(); // simulate a missed recompute
  const shared = snapshot(db, SHARED);
  const rolledBack = snapshot(db, LEGACY);
  const { failures } = classify({ db, shared, rolledBack });
  assert.deepEqual(
    failures.map((f) => `${f.flowId}: ${f.reason} (mirror ${f.mirror})`),
    ["21: mirror names a Campaign but the Flow has no association (mirror 2)"],
  );
});
