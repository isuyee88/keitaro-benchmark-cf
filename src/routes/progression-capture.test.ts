import { Hono } from "hono";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { signJwt } from "../lib/jwt";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { progressionCapture } from "./progression-capture";
import { readTrustedCapture } from "../lib/progression-capture";

const app = new Hono().route("/capture", progressionCapture);
const secret = "capture-control-admin-secret-104-000000";
const versionId = "11111111-1111-4111-8111-111111111111";
const deploymentId = "22222222-2222-4222-8222-222222222222";
const tag = `gh-${"a".repeat(40)}`;
let authorization: string;
const databases: Awaited<ReturnType<typeof createTestD1>>[] = [];
beforeAll(async () => {
  authorization = `Bearer ${(await signJwt("admin", secret)).token}`;
});
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

async function fixture(registered = true) {
  const DB = await createTestD1();
  databases.push(DB);
  DB.exec(`INSERT INTO campaigns(id,name) VALUES(1,'Capture control');
    INSERT INTO flows(id,campaign_id,name,landing_offer_mode,schema_revision)
      VALUES(2,'1','Capture Flow','independent','55555555-5555-4555-8555-555555555555');
    INSERT INTO app_settings(key,value) VALUES('privacy','{"allowCollectingData":true}');`);
  if (registered)
    DB.raw
      .prepare(
        `INSERT INTO progression_capture_deployments
    (id,resource_role,worker_version_id,worker_version_tag,release_message,evidence)
    VALUES(?,'production',?,?,'verified test release',?)`,
      )
      .run(deploymentId, versionId, tag, `deployment:${deploymentId}`);
  const primary = { ...DB, prepare: vi.fn(DB.prepare) };
  const env = {
    DB: { ...DB, withSession: vi.fn(() => primary) },
    ENVIRONMENT: "prod",
    ADMIN_JWT_SECRET: secret,
    CF_VERSION_METADATA: { id: versionId, tag, timestamp: "2026-11-10T00:00:00.000Z" },
    ADMIN_RATE_LIMITER: { limit: vi.fn().mockResolvedValue({ success: true }) },
  };
  const post = (path = "/capture/1/2/enable", options: RequestInit = {}) =>
    app.request(path, { method: "POST", ...options, headers: { authorization, ...options.headers } }, env as never);
  return { DB, env, primary, post };
}

describe("#104 authenticated capture control", () => {
  it("authenticates before parsing or touching authority", async () => {
    const { env, primary } = await fixture();
    expect((await app.request("/capture/invalid/2/enable", { method: "POST" }, env as never)).status).toBe(401);
    expect(primary.prepare).not.toHaveBeenCalled();
    expect(env.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
  });
  it.each(["/capture/01/2/enable", "/capture/1/2/enable?since=2020-01-01", "/capture/1/2/enable?version=made-up"])(
    "rejects caller resource/control overrides before limiting or D1: %s",
    async (path) => {
      const { post, env, primary } = await fixture();
      expect((await post(path)).status).toBe(400);
      expect(env.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
      expect(primary.prepare).not.toHaveBeenCalled();
    },
  );
  it("does not accept body-supplied deployment/version/coverage evidence", async () => {
    const { post, env, primary } = await fixture();
    expect(
      (await post(undefined, { body: JSON.stringify({ deploymentId, versionId, since: "2020-01-01" }) })).status,
    ).toBe(400);
    expect(primary.prepare).not.toHaveBeenCalled();
    expect(env.ADMIN_RATE_LIMITER.limit).not.toHaveBeenCalled();
  });
  it("cannot enroll an unregistered deployment through the enable route", async () => {
    const { post, DB } = await fixture(false);
    const result = await post();
    expect(result.status).toBe(503);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM progression_capture_deployments").get().n).toBe(0);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs").get().n).toBe(0);
  });
  it("enables and disables only the requested scope and preserves all historical rows", async () => {
    const { post, DB, env } = await fixture();
    const result = await post();
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    const capture = await readTrustedCapture(env as never, { campaignId: "1", flowId: "2" });
    expect(capture?.generation).toMatch(/^business:/);
    expect((await post("/capture/1/2/disable")).status).toBe(200);
    expect(await readTrustedCapture(env as never, { campaignId: "1", flowId: "2" })).toBeNull();
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs").get().n).toBe(1);
    expect(env.ADMIN_RATE_LIMITER.limit).toHaveBeenCalledWith({
      key: expect.stringMatching(/^progression-capture:.+/),
    });
  });
  it("limits before D1 and never returns private errors", async () => {
    const { post, env, primary } = await fixture();
    env.ADMIN_RATE_LIMITER.limit.mockResolvedValue({ success: false });
    const denied = await post();
    expect(denied.status).toBe(429);
    expect(denied.headers.get("retry-after")).toBe("60");
    expect(primary.prepare).not.toHaveBeenCalled();
    env.ADMIN_RATE_LIMITER.limit.mockRejectedValue(new Error("private limiter token"));
    const failed = await post();
    expect(failed.status).toBe(503);
    expect(await failed.text()).not.toMatch(/private|token/);
  });
});
