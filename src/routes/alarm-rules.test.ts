import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "test-admin-secret-0123456789abcdef";

describe("/api/admin/alarm-rules CRUD (#929/#954)", () => {
  let DB: any;
  let auth: { authorization: string };

  beforeEach(async () => {
    DB = await createTestD1();
    const { token } = await signJwt("admin", SECRET);
    auth = { authorization: `Bearer ${token}` };
  });

  afterEach(() => DB.close());

  const env = () => ({ DB, ADMIN_JWT_SECRET: SECRET, ENVIRONMENT: "test" }) as any;

  it("validates payload, creates/lists/deletes alarm rules, and exposes fired alarms in /api/admin/notifications", async () => {
    // Missing roiBelow for roi metric -> 400
    const bad = await app.request(
      "/api/admin/alarm-rules/roi-1",
      {
        method: "PUT",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ metric: "roi", channel: "feishu", cooldownMs: 3_600_000 }),
      },
      env(),
    );
    expect(bad.status).toBe(400);

    // Valid upsert
    const put = await app.request(
      "/api/admin/alarm-rules/roi-1",
      {
        method: "PUT",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify({ metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }),
      },
      env(),
    );
    expect(put.status).toBe(200);

    const list = await app.request("/api/admin/alarm-rules", { headers: auth }, env());
    expect(list.status).toBe(200);
    expect((await list.json()) as any).toMatchObject({
      ok: true,
      rules: [{ id: "roi-1", metric: "roi", channel: "feishu", roiBelow: 0, cooldownMs: 3_600_000 }],
    });

    // Insert fired alarm log and verify notifications returns it
    await DB.prepare(
      `INSERT INTO admin_logs (category, entity_type, entity_id, action, metadata, created_at)
       VALUES ('alarm', 'alarm_rule', 'roi-1', 'rule_fired', ?, '2026-12-07T01:00:00.000Z')`,
    )
      .bind(JSON.stringify({ metric: "roi", message: "ROI -20 低于阈值 0" }))
      .run();

    const notif = await app.request("/api/admin/notifications", { headers: auth }, env());
    expect(notif.status).toBe(200);
    const body = (await notif.json()) as { items: Array<{ kind: string; detail: string }> };
    expect(body.items.some((i) => i.kind === "alarm" && i.detail.includes("ROI -20"))).toBe(true);

    // Delete
    const del = await app.request("/api/admin/alarm-rules/roi-1", { method: "DELETE", headers: auth }, env());
    expect(del.status).toBe(200);
    const listAfter = await app.request("/api/admin/alarm-rules", { headers: auth }, env());
    expect(((await listAfter.json()) as { rules: unknown[] }).rules).toEqual([]);
  });
});
