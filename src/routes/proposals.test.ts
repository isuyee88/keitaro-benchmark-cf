import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { generateOptimizationProposals } from "../lib/optimizer-engine";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";

describe("Optimizer engine P0 & sync_jobs registry (#984/#985/#987)", () => {
  let DB: any;
  let auth: { authorization: string };

  beforeEach(async () => {
    DB = await createTestD1();
    const { token } = await signJwt("admin", SECRET);
    auth = { authorization: `Bearer ${token}` };
  });

  afterEach(() => DB.close());

  const env = () => ({ DB, ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "test" }) as any;

  it("generates stop-loss (2x payout 0 conv / low ROI) and scale-up proposals deterministically", () => {
    const out = generateOptimizationProposals([
      {
        campaignId: "1",
        targetType: "zone",
        targetId: "z-bad",
        clicks: 100,
        conversions: 0,
        spend: 10,
        revenue: 0,
        payout: 4,
      },
      { campaignId: "1", targetType: "offer", targetId: "o-win", clicks: 200, conversions: 5, spend: 20, revenue: 35 },
      { campaignId: "1", targetType: "flow", targetId: "f-meh", clicks: 20, conversions: 1, spend: 5, revenue: 5 },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ targetId: "z-bad", action: "blacklist" });
    expect(out[1]).toMatchObject({ targetId: "o-win", action: "scale_up" });
  });

  it("persists proposals, supports approve/reject review workflow, and seeds built-in sync_jobs", async () => {
    const evalRes = await app.request(
      "/api/admin/proposals/evaluate",
      {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({
          persist: true,
          rows: [
            {
              campaignId: "1",
              targetType: "zone",
              targetId: "z-99",
              clicks: 80,
              conversions: 0,
              spend: 12,
              revenue: 0,
              payout: 5,
            },
          ],
        }),
      },
      env(),
    );
    expect(evalRes.status).toBe(200);
    const created = (await evalRes.json()) as { created: number; ids: string[] };
    expect(created.created).toBe(1);

    const review = await app.request(
      `/api/admin/proposals/${created.ids[0]}/review`,
      {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ decision: "approved" }),
      },
      env(),
    );
    expect(review.status).toBe(200);

    const listed = await app.request("/api/admin/proposals?status=approved", { headers: auth }, env());
    expect(((await listed.json()) as { items: Array<{ id: string; status: string }> }).items[0]).toMatchObject({
      id: created.ids[0],
      status: "approved",
    });

    const jobsRes = await app.request("/api/admin/proposals/sync-jobs", { headers: auth }, env());
    expect(jobsRes.status).toBe(200);
    const jobsBody = (await jobsRes.json()) as { jobs: Array<{ id: string }> };
    expect(jobsBody.jobs.some((j) => j.id === "asn-ip-reputation")).toBe(true);
    const countRow = DB.raw.prepare("SELECT COUNT(*) AS n FROM sync_jobs").get() as { n: number };
    expect(countRow.n).toBe(0);
  });

  it("POST /api/admin/proposals/:id/apply executes approved proposal, updates status to executed, and writes admin_logs (#1190 P1-m)", async () => {
    DB.raw.exec("INSERT INTO campaigns(id, name, state, blacklist) VALUES (1, 'Camp 1', 'active', '[]')");

    const evalRes = await app.request(
      "/api/admin/proposals/evaluate",
      {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({
          persist: true,
          rows: [
            {
              campaignId: "1",
              targetType: "zone",
              targetId: "z-99",
              clicks: 80,
              conversions: 0,
              spend: 12,
              revenue: 0,
              payout: 5,
            },
          ],
        }),
      },
      env(),
    );
    const created = (await evalRes.json()) as { ids: string[] };
    const proposalId = created.ids[0];

    // 未审批直接执行应被拒绝（409 invalid_state）且落审计
    const unapproved = await app.request(
      `/api/admin/proposals/${proposalId}/apply`,
      { method: "POST", headers: auth },
      env(),
    );
    expect(unapproved.status).toBe(409);

    // 审批通过
    const review = await app.request(
      `/api/admin/proposals/${proposalId}/review`,
      {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ decision: "approved" }),
      },
      env(),
    );
    expect(review.status).toBe(200);

    // 执行已审批提案
    const applyRes = await app.request(
      `/api/admin/proposals/${proposalId}/apply`,
      { method: "POST", headers: auth },
      env(),
    );
    expect(applyRes.status).toBe(200);
    const applyBody = (await applyRes.json()) as { ok: boolean; status: string };
    expect(applyBody).toMatchObject({ ok: true, status: "executed" });

    // 验证 Campaign 黑名单已写入
    const camp = (await DB.prepare("SELECT blacklist FROM campaigns WHERE id = 1").first()) as { blacklist: string };
    expect(JSON.parse(camp.blacklist)).toEqual([{ type: "sub_id_1", value: "z-99" }]);

    // 重复执行应幂等拒绝（409 invalid_state）
    const replay = await app.request(
      `/api/admin/proposals/${proposalId}/apply`,
      { method: "POST", headers: auth },
      env(),
    );
    expect(replay.status).toBe(409);

    // 验证 admin_logs 审计留痕
    const logs = (
      await DB.prepare(
        "SELECT category, entity_id, action, status FROM admin_logs WHERE category = 'optimizer' ORDER BY id ASC",
      ).all()
    ).results as Array<{ category: string; entity_id: string; action: string; status: number | null }>;
    expect(logs.map((l) => l.action)).toEqual([
      "proposal_apply_rejected",
      "proposal_approved",
      "proposal_executed",
      "proposal_apply_rejected",
    ]);
  });

  it("POST /api/admin/proposals/:id/apply rejects AIP-managed proposals (409 aip_readonly) without mutating campaigns (#1791 A6.2)", async () => {
    DB.raw.exec("INSERT INTO campaigns(id, name, state, blacklist) VALUES (2, 'Camp AIP', 'active', '[]')");
    DB.raw.exec(`
      INSERT INTO optimization_proposals (id, campaign_id, target_type, target_id, action, reason, metrics_json, status, reviewed_by)
      VALUES ('aip:prop-1', '2', 'zone', 'z-aip', 'blacklist', 'AIP pilot stop-loss', '{"clicks":100,"conversions":0,"spend":25,"revenue":0,"roi":-100,"aipReadOnly":true,"executionMode":"aip_readonly"}', 'approved', 'ops@isuyee.com')
    `);

    const listed = await app.request("/api/admin/proposals?status=approved", { headers: auth }, env());
    expect(listed.status).toBe(200);
    const listBody = (await listed.json()) as { items: Array<{ id: string; executionMode: string }> };
    expect(listBody.items.find((i) => i.id === "aip:prop-1")?.executionMode).toBe("aip_readonly");

    const applyRes = await app.request(
      "/api/admin/proposals/aip:prop-1/apply",
      { method: "POST", headers: auth },
      env(),
    );
    expect(applyRes.status).toBe(409);
    const applyBody = (await applyRes.json()) as { ok: boolean; error: string };
    expect(applyBody).toMatchObject({ ok: false, error: "aip_readonly" });

    const camp = (await DB.prepare("SELECT blacklist FROM campaigns WHERE id = 2").first()) as { blacklist: string };
    expect(JSON.parse(camp.blacklist)).toEqual([]);
  });
});
