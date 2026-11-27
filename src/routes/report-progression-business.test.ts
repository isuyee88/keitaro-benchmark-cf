import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { backfillCampaignFlows } from "../lib/campaign-flows";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { progressionSummarySchema } from "../../shared/progression-report-contract";

const secret = "capture-report-admin-secret-104-000000";
const versionId = "11111111-1111-4111-8111-111111111111";
const deploymentId = "22222222-2222-4222-8222-222222222222";
const generation = "business:33333333-3333-4333-8333-333333333333";
const tag = `gh-${"a".repeat(40)}`;
const now = Date.now(),
  since = new Date(now - 600_000).toISOString(),
  until = new Date(now - 60_000).toISOString();
const before = new Date(now - 1_200_000).toISOString();
const url = `/api/report/progression?${new URLSearchParams({ campaign_id: "1", flow_id: "2", since_iso: since, until_iso: until })}`;
let authorization: string;
const databases: Awaited<ReturnType<typeof createTestD1>>[] = [];
beforeAll(async () => {
  authorization = `Bearer ${(await signJwt("admin", secret)).token}`;
});
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

async function fixture(options: { enabledAt?: string; disabledAt?: string; watermark?: boolean } = {}) {
  const DB = await createTestD1();
  databases.push(DB);
  DB.exec(`INSERT INTO campaigns(id,name) VALUES(1,'Capture report');
    INSERT INTO flows(id,campaign_id,name,landing_offer_mode,schema_revision)
      VALUES(2,'1','Capture Flow','independent','55555555-5555-4555-8555-555555555555');
    INSERT INTO app_settings(key,value) VALUES('privacy','{"allowCollectingData":true}');`);
  // Campaign membership is the shared association rule; a Flow row alone no longer grants it.
  await backfillCampaignFlows(DB);
  // Historical records are trusted test fixtures; no HTTP/control API accepts historical enable timestamps.
  DB.raw
    .prepare(
      `INSERT INTO progression_capture_deployments
    (id,resource_role,worker_version_id,worker_version_tag,release_message,evidence,verified_at)
    VALUES(?,'production',?,?,'verified test release',?,?)`,
    )
    .run(deploymentId, versionId, tag, `deployment:${deploymentId}`, before);
  DB.raw
    .prepare(
      `INSERT INTO progression_capture_epochs
    (generation,resource_role,campaign_id,flow_id,deployment_id,enabled_at,disabled_at,ingestion_until,ingestion_evidence)
    VALUES(?,'production','1','2',?,?,?,?,?)`,
    )
    .run(
      generation,
      deploymentId,
      options.enabledAt ?? before,
      options.disabledAt ?? null,
      options.watermark ? until : null,
      options.watermark ? "verified-ingestion:test" : null,
    );
  const env = {
    DB: { ...DB, withSession: vi.fn(() => DB) },
    ENVIRONMENT: "prod",
    ADMIN_JWT_SECRET: secret,
    CF_VERSION_METADATA: { id: versionId, tag, timestamp: before },
    ADMIN_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
    ANALYTICS_SQL: {
      query: vi.fn().mockResolvedValue({
        data: [{ events: 4, lpViews: 2, lpClicks: 1, offerVisits: 2 }],
        rows: 1,
        statistics: { elapsed_ms: 1, rows_read: 4, bytes_read: 100 },
      }),
    },
    CLICK_AE: { writeDataPoint: vi.fn() },
    PROGRESSION_AE: { writeDataPoint: vi.fn() },
  };
  const read = async () => {
    const response = await app.request(url, { headers: { authorization } }, env as never);
    return {
      response,
      body: (await response.json()) as { summary: ReturnType<typeof progressionSummarySchema.parse> },
    };
  };
  return { DB, env, read };
}

describe("#104 direct business reader with independent capture coverage", () => {
  it("reads one exact trusted generation only after complete scope coverage", async () => {
    const { env, read } = await fixture();
    const { response, body } = await read();
    expect(response.status).toBe(200);
    expect(body.summary.capture).toMatchObject({
      state: "available",
      generation,
      evidence: `deployment:${deploymentId}`,
    });
    expect(body.summary.metrics.lpViews.value).toBe(2);
    expect(body.summary.metrics.lpCtr.value).toBe(50);
    expect(body.summary.coverage).toEqual({
      complete: true,
      coveredIntervals: [{ since, until }],
      missingIntervals: [],
    });
    expect(progressionSummarySchema.safeParse(body.summary).success).toBe(true);
    expect(env.ANALYTICS_SQL.query).toHaveBeenCalledTimes(1);
    expect(env.ANALYTICS_SQL.query.mock.calls[0][0]).toMatchObject({
      params: { campaignId: "1", flowId: "2", since, until, generation },
    });
    expect(env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
    expect(env.PROGRESSION_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it("keeps a successful empty query pending without an independent ingestion watermark", async () => {
    const { env, read } = await fixture();
    env.ANALYTICS_SQL.query.mockResolvedValue({
      data: [{ events: 0, lpViews: null, lpClicks: null, offerVisits: null }],
      rows: 1,
      statistics: { elapsed_ms: 1, rows_read: 0, bytes_read: 0 },
    } as never);
    const { body } = await read();
    expect(body.summary.capture.state).toBe("pending");
    expect(body.summary.queryState).toBe("ready");
    expect(body.summary.source).toBe("ae");
    expect(body.summary.coverage.complete).toBe(true);
    expect(
      Object.values(body.summary.metrics).every((metric) => metric.value === null && metric.reason === "awaiting_data"),
    ).toBe(true);
    expect(progressionSummarySchema.safeParse(body.summary).success).toBe(true);
  });

  it("represents a known empty covered range as zero only with independent watermark evidence", async () => {
    const { env, read } = await fixture({ watermark: true });
    env.ANALYTICS_SQL.query.mockResolvedValue({
      data: [{ events: 0, lpViews: null, lpClicks: null, offerVisits: null }],
      rows: 1,
      statistics: { elapsed_ms: 1, rows_read: 0, bytes_read: 0 },
    } as never);
    const { body } = await read();
    expect(body.summary.capture.state).toBe("available");
    expect(body.summary.metrics.lpViews.value).toBe(0);
    expect(body.summary.metrics.lpCtr).toMatchObject({ value: null, reason: "zero_denominator" });
    expect(progressionSummarySchema.safeParse(body.summary).success).toBe(true);
  });

  it("keeps unsupported history outside a real enable boundary partial without querying AE", async () => {
    const enabledAt = new Date(now - 300_000).toISOString();
    const { env, read } = await fixture({ enabledAt });
    const { body } = await read();
    expect(body.summary.capture.state).toBe("partial");
    expect(body.summary.coverage).toEqual({
      complete: false,
      coveredIntervals: [{ since: enabledAt, until }],
      missingIntervals: [{ since, until: enabledAt, reason: "coverage_incomplete" }],
    });
    expect(Object.values(body.summary.metrics).every((metric) => metric.value === null)).toBe(true);
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    expect(progressionSummarySchema.safeParse(body.summary).success).toBe(true);
  });

  it("does not combine two capture generations into one v1 report", async () => {
    const middle = new Date(now - 300_000).toISOString();
    const { DB, env, read } = await fixture({ disabledAt: middle });
    DB.raw
      .prepare(
        `INSERT INTO progression_capture_epochs(generation,resource_role,campaign_id,flow_id,deployment_id,enabled_at)
      VALUES(?,'production','1','2',?,?)`,
      )
      .run("business:44444444-4444-4444-8444-444444444444", deploymentId, middle);
    const { body } = await read();
    expect(body.summary.capture.state).toBe("partial");
    expect(Object.values(body.summary.metrics).every((metric) => metric.value === null)).toBe(true);
    expect(body.summary.coverage.complete).toBe(false);
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
    expect(progressionSummarySchema.safeParse(body.summary).success).toBe(true);
  });

  it("fails safe when an open epoch no longer belongs to the serving deployment", async () => {
    const { env, read } = await fixture();
    env.CF_VERSION_METADATA.id = deploymentId;
    const { response, body } = await read();
    expect(response.status).toBe(503);
    expect(body.summary.capture.state).toBe("unavailable");
    expect(body.summary.metrics.lpViews.reason).toBe("coverage_unknown");
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it("retains closed historical coverage after privacy is disabled", async () => {
    const { DB, read } = await fixture();
    DB.exec(`UPDATE app_settings SET value='{"allowCollectingData":false}' WHERE key='privacy'`);
    const { body } = await read();
    expect(body.summary.capture.state).toBe("available");
  });

  it("keeps malformed AE data unavailable rather than converting it into business zero", async () => {
    const { env, read } = await fixture();
    env.ANALYTICS_SQL.query.mockResolvedValue({ data: [], rows: 0 } as never);
    const { response, body } = await read();
    expect(response.status).toBe(503);
    expect(body.summary.capture.state).toBe("unavailable");
    expect(Object.values(body.summary.metrics).every((metric) => metric.value === null)).toBe(true);
  });

  it("does not represent an epoch closed in its opening millisecond as covered time", async () => {
    const middle = new Date(now - 300_000).toISOString();
    const { env, read } = await fixture({ enabledAt: middle, disabledAt: middle });
    const { body } = await read();
    expect(body.summary.capture.state).toBe("not_enabled");
    expect(body.summary.coverage.coveredIntervals).toEqual([]);
    expect(progressionSummarySchema.safeParse(body.summary).success).toBe(true);
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });

  it("does not let an empty epoch hide a later positive capture interval", async () => {
    const middle = new Date(now - 300_000).toISOString();
    const { DB, env, read } = await fixture({ enabledAt: middle, disabledAt: middle });
    const nextGeneration = "business:44444444-4444-4444-8444-444444444444";
    DB.raw
      .prepare(
        `INSERT INTO progression_capture_epochs(generation,resource_role,campaign_id,flow_id,deployment_id,enabled_at)
      VALUES(?,'production','1','2',?,?)`,
      )
      .run(nextGeneration, deploymentId, middle);
    const { body } = await read();
    expect(body.summary.capture).toMatchObject({ state: "partial", generation: nextGeneration });
    expect(body.summary.coverage.coveredIntervals).toEqual([{ since: middle, until }]);
    expect(progressionSummarySchema.safeParse(body.summary).success).toBe(true);
    expect(env.ANALYTICS_SQL.query).not.toHaveBeenCalled();
  });
});
