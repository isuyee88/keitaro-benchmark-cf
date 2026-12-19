// privacy.test.ts —— #1198 P0-7 DSAR（erasure / export）与权限边界测试。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { encodeUuidToOutboundSubId } from "../lib/crockford-base32";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "privacy-test-secret-0123456789abcdef";

describe("P0-7 DSAR /api/admin/privacy/*", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let adminToken: string;
  let memberToken: string;

  beforeEach(async () => {
    DB = await createTestD1();
    adminToken = (await signJwt("privacy-admin", SECRET, Date.now(), { role: "administrator" })).token;
    memberToken = (
      await signJwt("privacy-member", SECRET, Date.now(), {
        role: "member",
        permissions: { maintenance: ["read", "write"], settings: ["read", "write"], reports: ["read"] },
      })
    ).token;
  });

  afterEach(() => DB.close());

  const call = (path: string, method = "GET", body?: unknown, bearer = adminToken) =>
    app.request(
      path,
      {
        method,
        headers: {
          "content-type": "application/json",
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      },
      { DB, ADMIN_JWT_SECRET: SECRET } as never,
    );

  const seedSubject = async (clickId: string, visitorKey?: string) => {
    await DB.prepare(
      `INSERT INTO conversion_click_context
         (campaign_id, click_id, schema_version, captured_at, expires_at, payload_hash, network_json, client_json, dimensions_json, sub_ids_json, raw_cf_status)
       VALUES ('1', ?, 1, '2026-12-01T00:00:00.000Z', 9999999999999, 'hash-1', ?, ?, ?, '["sub1"]', 'captured')`,
    )
      .bind(
        clickId,
        JSON.stringify({ ip: "203.0.113.42", country: "DE", postback_key: "secret-key-123" }),
        JSON.stringify({ userAgent: "Mozilla/5.0", ...(visitorKey ? { visitorKey } : {}), apiToken: "tok-secret" }),
        JSON.stringify({ country: "DE", device: "desktop" }),
      )
      .run();

    await DB.prepare(`INSERT INTO conversion_context_jobs (campaign_id, click_id, state) VALUES ('1', ?, 'captured')`)
      .bind(clickId)
      .run();

    await DB.prepare(
      `INSERT INTO conversions
         (conversion_id, click_id, campaign_id, offer_id, status, status_raw, revenue, country, device, sub_id_1, mobile_operator)
       VALUES ('conv-1', ?, '1', '10', 'approved', 'sale', 12.5, 'DE', 'desktop', 'sub1', 'Vodafone')`,
    )
      .bind(clickId)
      .run();
  };

  it("enforces administrator-only access (401 without token, 403 for member)", async () => {
    const unauth = await app.request("/api/admin/privacy/export?click_id=c1", {}, {
      DB,
      ADMIN_JWT_SECRET: SECRET,
    } as never);
    expect(unauth.status).toBe(401);

    const memberExport = await call("/api/admin/privacy/export?click_id=c1", "GET", undefined, memberToken);
    expect(memberExport.status).toBe(403);

    const noRoleToken = (await signJwt("legacy", SECRET)).token;
    expect((await call("/api/admin/privacy/export?click_id=c1", "GET", undefined, noRoleToken)).status).toBe(403);
    expect(
      (await call("/api/admin/privacy/erasure", "POST", { clickId: "c1", dryRun: true }, noRoleToken)).status,
    ).toBe(403);

    const memberErasure = await call(
      "/api/admin/privacy/erasure",
      "POST",
      { clickId: "c1", dryRun: true },
      memberToken,
    );
    expect(memberErasure.status).toBe(403);
  });

  it("supports erasure dryRun preview (default true) without mutating rows, and requires confirm=true to execute", async () => {
    const clickUuid = "019a3f2c-7d1e-7abc-8def-0123456789ab";
    const shortSubId = encodeUuidToOutboundSubId(clickUuid);
    await seedSubject(clickUuid);
    // 同库存在不可变快照，确认 erasure 绝不触碰它
    await DB.prepare(
      "INSERT INTO landing_publication_guard_snapshots(landing_id, snapshot_hash, metadata_json, html) VALUES('1', ?, '{}', '<html>ok</html>')",
    )
      .bind("a".repeat(64))
      .run();

    // 1. 默认 dryRun=true（支持短 subid 解码回 UUID）
    const previewRes = await call("/api/admin/privacy/erasure", "POST", { clickId: shortSubId });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      ok: boolean;
      dryRun: boolean;
      affected: { conversion_click_context: number; conversion_context_jobs: number; conversions_anonymized: number };
    };
    expect(preview).toMatchObject({
      ok: true,
      dryRun: true,
      affected: {
        conversion_click_context: 1,
        conversion_context_jobs: 1,
        conversions_anonymized: 1,
      },
    });
    // 数据未被修改
    expect(((await DB.prepare("SELECT COUNT(*) AS n FROM conversion_click_context").first()) as { n: number }).n).toBe(
      1,
    );

    // 2. dryRun=false 但缺少 confirm=true → 400
    const noConfirmRes = await call("/api/admin/privacy/erasure", "POST", { clickId: clickUuid, dryRun: false });
    expect(noConfirmRes.status).toBe(400);

    // 3. dryRun=false + confirm=true → 清理 context/jobs 并匿名化 conversions 冗余维度，不触碰 immutable 表
    const execRes = await call("/api/admin/privacy/erasure", "POST", {
      clickId: clickUuid,
      dryRun: false,
      confirm: true,
    });
    expect(execRes.status).toBe(200);
    const execBody = (await execRes.json()) as {
      ok: boolean;
      dryRun: boolean;
      deleted: { conversion_click_context: number; conversion_context_jobs: number; conversions_anonymized: number };
    };
    expect(execBody).toMatchObject({
      ok: true,
      dryRun: false,
      deleted: {
        conversion_click_context: 1,
        conversion_context_jobs: 1,
        conversions_anonymized: 1,
      },
    });

    expect(((await DB.prepare("SELECT COUNT(*) AS n FROM conversion_click_context").first()) as { n: number }).n).toBe(
      0,
    );
    expect(((await DB.prepare("SELECT COUNT(*) AS n FROM conversion_context_jobs").first()) as { n: number }).n).toBe(
      0,
    );

    const conv = (await DB.prepare(
      "SELECT country, device, sub_id_1, mobile_operator, revenue FROM conversions WHERE click_id = ?",
    )
      .bind(clickUuid)
      .first()) as Record<string, unknown>;
    expect(conv).toEqual({
      country: null,
      device: null,
      sub_id_1: null,
      mobile_operator: null,
      revenue: 12.5,
    });

    const logs = (await DB.prepare(
      "SELECT category, action FROM admin_logs WHERE category = 'privacy' ORDER BY id ASC",
    ).all()) as {
      results: Array<{ category: string; action: string }>;
    };
    expect(logs.results.map((r) => r.action)).toEqual(["erasure_dry_run", "erasure_execute"]);
  });

  it("supports erasure by visitorKey", async () => {
    const visitorKey = "b".repeat(64);
    await seedSubject("click-visitor-1", visitorKey);

    const res = await call("/api/admin/privacy/erasure", "POST", {
      visitorKey,
      dryRun: false,
      confirm: true,
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { deleted: { conversion_click_context: number } };
    expect(body.deleted.conversion_click_context).toBe(1);
    expect(((await DB.prepare("SELECT COUNT(*) AS n FROM conversion_click_context").first()) as { n: number }).n).toBe(
      0,
    );
  });

  it("deduplicates conversion_click_context count and delete when both clickId and visitorKey match the same row", async () => {
    const clickId = "click-both-1";
    const visitorKey = "c".repeat(64);
    await seedSubject(clickId, visitorKey);

    const previewRes = await call("/api/admin/privacy/erasure", "POST", {
      clickId,
      visitorKey,
      dryRun: true,
    });
    expect(previewRes.status).toBe(200);
    const preview = (await previewRes.json()) as {
      affected: { conversion_click_context: number; conversion_context_jobs: number; conversions_anonymized: number };
    };
    expect(preview.affected).toEqual({
      conversion_click_context: 1,
      conversion_context_jobs: 1,
      conversions_anonymized: 1,
    });

    const execRes = await call("/api/admin/privacy/erasure", "POST", {
      clickId,
      visitorKey,
      dryRun: false,
      confirm: true,
    });
    expect(execRes.status).toBe(200);
    const execBody = (await execRes.json()) as {
      deleted: { conversion_click_context: number; conversion_context_jobs: number; conversions_anonymized: number };
    };
    expect(execBody.deleted).toEqual(preview.affected);
  });

  it("exports portable JSON by click_id with secret fields redacted and writes audit log", async () => {
    await seedSubject("click-export-1");

    const res = await call("/api/admin/privacy/export?click_id=click-export-1");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      ok: boolean;
      data: {
        clickContexts: Array<{ network: Record<string, unknown>; client: Record<string, unknown> }>;
        contextJobs: unknown[];
        conversions: unknown[];
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.clickContexts).toHaveLength(1);
    expect(body.data.clickContexts[0].network.ip).toBe("203.0.113.42");
    expect(body.data.clickContexts[0].network.postback_key).toBe("[REDACTED]");
    expect(body.data.clickContexts[0].client.apiToken).toBe("[REDACTED]");
    expect(body.data.contextJobs).toHaveLength(1);
    expect(body.data.conversions).toHaveLength(1);

    const log = (await DB.prepare(
      "SELECT category, action, entity_id FROM admin_logs WHERE category = 'privacy'",
    ).first()) as {
      category: string;
      action: string;
      entity_id: string;
    };
    expect(log).toEqual({
      category: "privacy",
      action: "dsar_export",
      entity_id: "click-export-1",
    });
  });
});
