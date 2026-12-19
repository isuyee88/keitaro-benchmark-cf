// routes/alarm-rules.test.ts —— #929/#954 + #1185 D4 F4：告警规则管理端点的校验/往返/种子可见性/审计。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";

async function jsonOf(res: Response): Promise<any> {
  return (await res.json()) as any;
}

describe("/api/admin/alarm-rules CRUD + scope (#929/#954 + #1185 D4 F4)", () => {
  let DB: any;
  let auth: { authorization: string };

  beforeEach(async () => {
    DB = await createTestD1();
    const { token } = await signJwt("admin", SECRET);
    auth = { authorization: `Bearer ${token}` };
  });

  afterEach(() => DB.close());

  const env = () => ({ DB, ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "test" }) as any;
  const put = (id: string, body: unknown) =>
    app.request(
      `/api/admin/alarm-rules/${encodeURIComponent(id)}`,
      { method: "PUT", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify(body) },
      env(),
    );
  const get = () => app.request("/api/admin/alarm-rules", { headers: auth }, env());
  const del = (id: string) =>
    app.request(`/api/admin/alarm-rules/${encodeURIComponent(id)}`, { method: "DELETE", headers: auth }, env());

  async function seedScopes() {
    DB.raw.exec(`
      INSERT INTO campaigns (id, name, state, archived_at) VALUES
        (7, 'Campaign Seven', 'active', NULL),
        (8, 'Archived Campaign', 'active', '2026-12-01T00:00:00.000Z');
      INSERT INTO offers (id, name, url, status, archived_at) VALUES
        (9, 'Offer Nine', 'https://o9.example', 'active', NULL),
        (10, 'Archived Offer', 'https://o10.example', 'active', '2026-12-01T00:00:00.000Z');
    `);
  }

  it("validates payload, creates/lists/deletes account rules, exposes seeded disabled rules and fired alarms", async () => {
    // Missing roiBelow for roi metric -> 400
    const bad = await put("roi-1", { metric: "roi", channel: "feishu", cooldownMs: 3_600_000 });
    expect(bad.status).toBe(400);

    // Valid upsert (legacy payload without scopeType/enabled → account + enabled)
    const created = await put("roi-1", {
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
    });
    expect(created.status).toBe(200);
    expect((await jsonOf(created)).rule).toMatchObject({
      id: "roi-1",
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
      scopeType: "account",
      enabled: true,
    });

    // GET returns all rules: created account rule + 4 seeded disabled rules.
    const list = await get();
    expect(list.status).toBe(200);
    const body = await jsonOf(list);
    expect(body.ok).toBe(true);
    expect(body.rules.find((r: any) => r.id === "roi-1")).toMatchObject({
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
      scopeType: "account",
      enabled: true,
    });
    const seeds = body.rules.filter((r: any) => r.id.startsWith("seed:"));
    expect(seeds.map((r: any) => r.id).sort()).toEqual([
      "seed:account-roi-loss",
      "seed:campaign-conversion-drop",
      "seed:campaign-roi-loss",
      "seed:offer-cap-hit",
    ]);
    expect(seeds.every((r: any) => r.enabled === false)).toBe(true); // 默认停用对管理端可见
    expect(seeds.find((r: any) => r.id === "seed:campaign-roi-loss")).toMatchObject({
      scopeType: "campaign",
      campaignId: "*",
    });

    // Insert fired alarm log (scoped, with target label) and verify notifications returns it with label.
    await DB.prepare(
      `INSERT INTO admin_logs (category, entity_type, entity_id, action, metadata, created_at)
       VALUES ('alarm', 'alarm_rule', 'roi-1', 'rule_fired', ?, '2026-12-07T01:00:00.000Z')`,
    )
      .bind(JSON.stringify({ metric: "roi", message: "ROI -20 低于阈值 0", targetLabel: "Campaign 42" }))
      .run();

    const notif = await app.request("/api/admin/notifications", { headers: auth }, env());
    expect(notif.status).toBe(200);
    const notifBody = (await notif.json()) as { items: Array<{ kind: string; detail: string }> };
    expect(notifBody.items.some((i) => i.kind === "alarm" && i.detail === "[Campaign 42] ROI -20 低于阈值 0")).toBe(
      true,
    );

    // Delete
    const deleted = await del("roi-1");
    expect(deleted.status).toBe(200);
    const listAfter = await jsonOf(await get());
    expect(listAfter.rules.some((r: any) => r.id === "roi-1")).toBe(false);
    expect(listAfter.rules.filter((r: any) => r.id.startsWith("seed:"))).toHaveLength(4);
  });

  it("rejects invalid scope combinations: missing target, campaign capHit, archived/missing target, extraneous fields", async () => {
    await seedScopes();
    const base = { metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 };

    const missingCampaign = await put("c-missing", { ...base, scopeType: "campaign" });
    expect(missingCampaign.status).toBe(400);
    expect((await jsonOf(missingCampaign)).issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: ["campaignId"] })]),
    );

    const campaignCapHit = await put("c-cap", {
      metric: "capHit",
      channel: "feishu",
      capRatio: 0.9,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "7",
    });
    expect(campaignCapHit.status).toBe(400);
    expect((await jsonOf(campaignCapHit)).issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: ["metric"], message: "capHit is not supported for campaign scope" }),
      ]),
    );

    const archivedCampaign = await put("c-arch", { ...base, scopeType: "campaign", campaignId: "8" });
    expect(archivedCampaign.status).toBe(400);
    expect(JSON.stringify(await jsonOf(archivedCampaign))).toContain("scope target does not exist or is archived");

    const missingOffer = await put("o-missing", { ...base, scopeType: "offer", offerId: "999" });
    expect(missingOffer.status).toBe(400);

    const accountWithCampaign = await put("a-extra", { ...base, scopeType: "account", campaignId: "7" });
    expect(accountWithCampaign.status).toBe(400);
    expect((await jsonOf(accountWithCampaign)).issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: ["campaignId"] })]),
    );

    const campaignWithOffer = await put("c-extra", {
      ...base,
      scopeType: "campaign",
      campaignId: "7",
      offerId: "9",
    });
    expect(campaignWithOffer.status).toBe(400);

    const badChars = await put("bad-target", { ...base, scopeType: "campaign", campaignId: "a b" });
    expect(badChars.status).toBe(400);

    // none of the rejected writes should have been persisted
    const rules = (await jsonOf(await get())).rules as any[];
    expect(
      rules.some((r) =>
        ["c-missing", "c-cap", "c-arch", "o-missing", "a-extra", "c-extra", "bad-target"].includes(r.id),
      ),
    ).toBe(false);
  });

  it("round-trips campaign/offer scope + enabled, validates wildcard '*', and preserves enabled on partial updates", async () => {
    await seedScopes();

    const campaignRule = await put("campaign-roi", {
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "7",
      enabled: false,
    });
    expect(campaignRule.status).toBe(200);

    const offerRule = await put("offer-cap", {
      metric: "capHit",
      channel: "console",
      capRatio: 0.9,
      cooldownMs: 1_800_000,
      scopeType: "offer",
      offerId: "9",
      enabled: true,
    });
    expect(offerRule.status).toBe(200);

    const wildcardCampaign = await put("campaign-all", {
      metric: "conversionDrop",
      channel: "feishu",
      conversionDropRate: 0.5,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "*",
      enabled: false,
    });
    expect(wildcardCampaign.status).toBe(200);
    const wildcardOffer = await put("offer-all", {
      metric: "capHit",
      channel: "feishu",
      capRatio: 0.9,
      cooldownMs: 3_600_000,
      scopeType: "offer",
      offerId: "*",
    });
    expect(wildcardOffer.status).toBe(200);

    const rules = (await jsonOf(await get())).rules as any[];
    expect(rules.find((r) => r.id === "campaign-roi")).toMatchObject({
      scopeType: "campaign",
      campaignId: "7",
      enabled: false,
      roiBelow: 0,
    });
    expect(rules.find((r) => r.id === "campaign-roi").offerId).toBeUndefined();
    expect(rules.find((r) => r.id === "offer-cap")).toMatchObject({
      scopeType: "offer",
      offerId: "9",
      enabled: true,
      capRatio: 0.9,
      channel: "console",
    });
    expect(rules.find((r) => r.id === "campaign-all")).toMatchObject({
      metric: "conversionDrop",
      conversionDropRate: 0.5,
      scopeType: "campaign",
      campaignId: "*",
      enabled: false,
    });
    expect(rules.find((r) => r.id === "offer-all")).toMatchObject({
      scopeType: "offer",
      offerId: "*",
      enabled: true,
    });

    // Toggle enabled on: full PUT with enabled=true → persisted.
    const enabledCampaign = await put("campaign-roi", {
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "7",
      enabled: true,
    });
    expect(enabledCampaign.status).toBe(200);
    let current = (await jsonOf(await get())).rules.find((r: any) => r.id === "campaign-roi");
    expect(current.enabled).toBe(true);

    // Partial PUT without enabled preserves existing enabled=true.
    const partial = await put("campaign-roi", {
      metric: "roi",
      channel: "feishu",
      roiBelow: -0.25,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "7",
    });
    expect(partial.status).toBe(200);
    current = (await jsonOf(await get())).rules.find((r: any) => r.id === "campaign-roi");
    expect(current).toMatchObject({ roiBelow: -0.25, enabled: true, scopeType: "campaign", campaignId: "7" });
  });

  it("audits rule create/update/delete in admin_logs with actor and before/after scope payloads", async () => {
    await seedScopes();
    await put("audit-roi", {
      metric: "roi",
      channel: "feishu",
      roiBelow: 0,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "7",
      enabled: false,
    });
    await put("audit-roi", {
      metric: "roi",
      channel: "feishu",
      roiBelow: -0.1,
      cooldownMs: 3_600_000,
      scopeType: "campaign",
      campaignId: "7",
      enabled: true,
    });
    await del("audit-roi");

    const logs = (
      await DB.prepare(
        "SELECT category, entity_type, entity_id, action, method, url, status, metadata FROM admin_logs WHERE category='alarm' AND entity_id='audit-roi' ORDER BY id",
      ).all()
    ).results as Array<Record<string, any>>;
    expect(logs.map((l) => l.action)).toEqual(["rule.created", "rule.updated", "rule.deleted"]);
    for (const log of logs) {
      expect(log).toMatchObject({
        category: "alarm",
        entity_type: "alarm_rule",
        entity_id: "audit-roi",
        method: log.action === "rule.deleted" ? "DELETE" : "PUT",
        status: 200,
      });
      const meta = JSON.parse(log.metadata);
      expect(meta.actor).toBe("admin");
      if (log.action === "rule.created") {
        expect(meta.before).toBeNull();
        expect(meta.after).toMatchObject({
          scopeType: "campaign",
          campaignId: "7",
          enabled: false,
          roiBelow: 0,
        });
      }
      if (log.action === "rule.updated") {
        expect(meta.before).toMatchObject({ scopeType: "campaign", campaignId: "7", enabled: false, roiBelow: 0 });
        expect(meta.after).toMatchObject({ scopeType: "campaign", campaignId: "7", enabled: true, roiBelow: -0.1 });
      }
      if (log.action === "rule.deleted") {
        expect(meta.rule).toMatchObject({ scopeType: "campaign", campaignId: "7", enabled: true, roiBelow: -0.1 });
      }
    }
  });

  it("rejects malformed ids and invalid metric-specific thresholds", async () => {
    expect((await put("bad id", { metric: "roi", roiBelow: 0, cooldownMs: 3_600_000 })).status).toBe(400);
    expect((await put("x".repeat(65), { metric: "roi", roiBelow: 0, cooldownMs: 3_600_000 })).status).toBe(400);
    expect((await put("x".repeat(65) + "a", { metric: "roi", roiBelow: 0, cooldownMs: 3_600_000 })).status).toBe(400);
    expect(
      (await put("cap-missing", { metric: "capHit", cooldownMs: 3_600_000, scopeType: "offer", offerId: "*" })).status,
    ).toBe(400);
    expect(
      (
        await put("cap-range", {
          metric: "capHit",
          capRatio: 1.5,
          cooldownMs: 3_600_000,
          scopeType: "offer",
          offerId: "*",
        })
      ).status,
    ).toBe(400);
    expect((await put("cd-missing", { metric: "conversionDrop", cooldownMs: 3_600_000 })).status).toBe(400);
    expect(
      (await put("cd-low", { metric: "conversionDrop", conversionDropRate: 0.01, cooldownMs: 3_600_000 })).status,
    ).toBe(400);
  });
});
