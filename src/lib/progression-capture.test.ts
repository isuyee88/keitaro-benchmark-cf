import { afterEach, describe, expect, it, vi } from "vitest";
import { createTestD1 } from "./testing/sqlite-d1";
import {
  closeCaptureDeployment,
  disableProgressionCapture,
  enableProgressionCapture,
  readCaptureEpochs,
  readTrustedCapture,
  registerVerifiedCaptureDeployment,
} from "./progression-capture";

const versionId = "11111111-1111-4111-8111-111111111111";
const deploymentId = "22222222-2222-4222-8222-222222222222";
const tag = `gh-${"a".repeat(40)}`;
const message = "commit verified by release workflow";
const scope = { campaignId: "1", flowId: "2" };
const databases: Awaited<ReturnType<typeof createTestD1>>[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

function proof(id = deploymentId, version = versionId) {
  return {
    deployment: { id, versions: [{ version_id: version, percentage: 100 }] },
    version: { id: version, annotations: { "workers/tag": tag, "workers/message": message } },
    expectedTag: tag,
    expectedMessage: message,
    health: { status: "ok", environment: "prod", db: "1.0", cloudflareVersion: { id: version, tag } },
  };
}

async function fixture() {
  const DB = await createTestD1();
  databases.push(DB);
  DB.exec(`INSERT INTO campaigns(id,name) VALUES(1,'Capture campaign'),(3,'Other campaign');
    INSERT INTO flows(id,campaign_id,name,landing_offer_mode,schema_revision)
      VALUES(2,'1','Capture Flow','independent','55555555-5555-4555-8555-555555555555');
    INSERT INTO app_settings(key,value) VALUES('privacy','{"allowCollectingData":true}');`);
  const primary = { prepare: DB.prepare, batch: DB.batch };
  const withSession = vi.fn().mockReturnValue(primary);
  const env = {
    DB: { ...DB, withSession },
    ENVIRONMENT: "prod",
    CF_VERSION_METADATA: { id: versionId, tag, timestamp: "2026-11-10T00:00:00.000Z" },
  };
  return { DB, env, withSession };
}

describe("#104 trusted capture authority and immutable epochs", () => {
  it("does not enable capture from a Worker version or AE readiness alone", async () => {
    const { env } = await fixture();
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
    expect(await enableProgressionCapture(env as never, scope)).toMatchObject({ ok: false });
  });

  it("requires matching 100% deployment, release provenance and exact healthy version", async () => {
    const { env, DB } = await fixture();
    const base = proof();
    for (const invalid of [
      { ...base, deployment: { ...base.deployment, versions: [{ version_id: versionId, percentage: 50 }] } },
      { ...base, version: { ...base.version, annotations: { "workers/tag": tag, "workers/message": "wrong" } } },
      { ...base, health: { ...base.health, cloudflareVersion: { id: deploymentId, tag } } },
      { ...base, health: { ...base.health, db: "unreachable" } },
      { ...base, expectedTag: "local-test" },
    ]) {
      expect(await registerVerifiedCaptureDeployment(env as never, invalid)).toMatchObject({ ok: false });
    }
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM progression_capture_deployments").get().n).toBe(0);
  });

  it("uses replica D1 by default for readTrustedCapture and supports primary fallback", async () => {
    const { env, withSession } = await fixture();
    expect(await registerVerifiedCaptureDeployment(env as never, proof())).toMatchObject({ ok: true });
    expect(await enableProgressionCapture(env as never, scope)).toMatchObject({ ok: true });
    withSession.mockClear();

    const capture = await readTrustedCapture(env as never, scope);
    expect(capture).toMatchObject({ evidence: `deployment:${deploymentId}` });
    expect(withSession).toHaveBeenCalledWith("first-unconstrained");
    expect(withSession).not.toHaveBeenCalledWith("first-primary");

    withSession.mockClear();
    const fallback = await readTrustedCapture({ ...env, CLICK_READ_MODE: "primary" } as never, scope);
    expect(fallback).toMatchObject({ evidence: `deployment:${deploymentId}` });
    expect(withSession).toHaveBeenCalledWith("first-primary");
  });

  it("uses primary D1, creates a new current epoch and isolates scope and serving version", async () => {
    const { env, withSession } = await fixture();
    expect(await registerVerifiedCaptureDeployment(env as never, proof())).toMatchObject({ ok: true });
    const before = Date.now();
    const opened = await enableProgressionCapture(env as never, scope);
    expect(opened).toMatchObject({ ok: true });
    const capture = await readTrustedCapture(env as never, scope);
    expect(capture).toMatchObject({ evidence: `deployment:${deploymentId}` });
    expect(capture?.generation).toMatch(/^business:[0-9a-f-]{36}$/);
    expect(Date.parse(capture!.enabledAt)).toBeGreaterThanOrEqual(before - 1000);
    expect(await readTrustedCapture(env as never, { campaignId: "3", flowId: "2" })).toBeNull();
    expect(await readTrustedCapture(env as never, { ...scope, schemaRevision: deploymentId })).toBeNull();
    expect(
      await readTrustedCapture(
        { ...env, CF_VERSION_METADATA: { ...env.CF_VERSION_METADATA, id: deploymentId } } as never,
        scope,
      ),
    ).toBeNull();
    expect(withSession).toHaveBeenCalledWith("first-primary");
  });

  it.each([
    "UPDATE flows SET collect_clicks=0 WHERE id=2",
    "UPDATE flows SET state='disabled' WHERE id=2",
    "UPDATE flows SET landing_offer_mode='paired' WHERE id=2",
    "UPDATE flows SET archived_at='2026-11-10' WHERE id=2",
    "UPDATE flows SET campaign_id='3' WHERE id=2",
    "UPDATE flows SET schema_revision='66666666-6666-4666-8666-666666666666' WHERE id=2",
    "UPDATE campaigns SET state='inactive' WHERE id=1",
    "UPDATE campaigns SET archived_at='2026-11-10' WHERE id=1",
    `UPDATE app_settings SET value='{"allowCollectingData":false}' WHERE key='privacy'`,
    `UPDATE app_settings SET value='{}' WHERE key='privacy'`,
    `DELETE FROM app_settings WHERE key='privacy'`,
  ])("closes the epoch atomically with an eligibility mutation: %s", async (sql) => {
    const { env, DB } = await fixture();
    await registerVerifiedCaptureDeployment(env as never, proof());
    await enableProgressionCapture(env as never, scope);
    DB.exec(sql);
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
    expect(DB.raw.prepare("SELECT disabled_at FROM progression_capture_epochs").get().disabled_at).not.toBeNull();
  });

  it("does not reuse the prior generation after disable and re-enable", async () => {
    const { env, DB } = await fixture();
    await registerVerifiedCaptureDeployment(env as never, proof());
    await enableProgressionCapture(env as never, scope);
    const first = await readTrustedCapture(env as never, scope);
    expect(await disableProgressionCapture(env as never, scope)).toMatchObject({ ok: true });
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
    await enableProgressionCapture(env as never, scope);
    const second = await readTrustedCapture(env as never, scope);
    expect(second?.generation).not.toBe(first?.generation);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs").get().n).toBe(2);
  });

  it("revokes the previous deployment and closes its epochs on version changes and rollback", async () => {
    const { env, DB } = await fixture();
    await registerVerifiedCaptureDeployment(env as never, proof());
    await enableProgressionCapture(env as never, scope);
    const first = await readTrustedCapture(env as never, scope);
    const next = "33333333-3333-4333-8333-333333333333";
    expect(await registerVerifiedCaptureDeployment(env as never, proof(next, next))).toMatchObject({ ok: true });
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
    expect(DB.raw.prepare("SELECT disabled_at FROM progression_capture_epochs").get().disabled_at).not.toBeNull();
    const rolledBack = "44444444-4444-4444-8444-444444444444";
    expect(await registerVerifiedCaptureDeployment(env as never, proof(rolledBack))).toMatchObject({ ok: true });
    await enableProgressionCapture(env as never, scope);
    expect((await readTrustedCapture(env as never, scope))?.generation).not.toBe(first?.generation);
    await closeCaptureDeployment(env as never);
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
  });

  it.each([null, "{}", '{"allowCollectingData":"true"}', '{"allowCollectingData":1}', "broken"])(
    "fails closed for missing, malformed or coerced privacy: %s",
    async (value) => {
      const { env, DB } = await fixture();
      await registerVerifiedCaptureDeployment(env as never, proof());
      if (value === null) DB.exec("DELETE FROM app_settings WHERE key='privacy'");
      else DB.raw.prepare("UPDATE app_settings SET value=? WHERE key='privacy'").run(value);
      expect(await enableProgressionCapture(env as never, scope)).toMatchObject({ ok: false });
      expect(await readTrustedCapture(env as never, scope)).toBeNull();
    },
  );

  it("treats D1 failure or missing primary-session support as unavailable capture", async () => {
    const { env } = await fixture();
    const bad = {
      ...env,
      DB: {
        withSession: vi.fn(() => {
          throw new Error("private database detail");
        }),
      },
    };
    expect(await readTrustedCapture(bad as never, scope)).toBeNull();
    expect(await readTrustedCapture({ ...env, DB: { prepare: vi.fn() } } as never, scope)).toBeNull();
  });

  it("bounds a stalled primary read so navigation can continue without capture", async () => {
    const { env } = await fixture();
    vi.useFakeTimers();
    try {
      const first = vi.fn(() => new Promise(() => {}));
      const broken = { ...env, DB: { withSession: () => ({ prepare: () => ({ bind: () => ({ first }) }) }) } };
      const read = readTrustedCapture(broken as never, scope);
      await vi.advanceTimersByTimeAsync(1001);
      expect(await read).toBeNull();
      expect(first).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps historical epochs after closing and rejects caller attempts to backfill enable time", async () => {
    const { env } = await fixture();
    await registerVerifiedCaptureDeployment(env as never, proof());
    expect(
      await enableProgressionCapture(env as never, { ...scope, since: "2020-01-01T00:00:00.000Z" } as never),
    ).toMatchObject({ ok: false });
    await enableProgressionCapture(env as never, scope);
    const first = await readTrustedCapture(env as never, scope);
    await disableProgressionCapture(env as never, scope);
    const epochs = await readCaptureEpochs(env as never, scope);
    expect(epochs).toMatchObject({ ok: true, epochs: [{ generation: first?.generation, ingestionUntil: null }] });
  });

  it("keeps the Node release proof and Worker enrollment contract consistent on real SQLite", async () => {
    const modulePath = "../../ops/scripts/ci/progression-capture-release.mjs";
    const { captureReleaseSql } = await import(modulePath);
    const base = proof();
    const invalid = [
      { ...base, expectedMessage: "" },
      { ...base, expectedMessage: "x".repeat(2049) },
      { ...base, expectedTag: "gh-short" },
      { ...base, health: { ...base.health, db: " unreachable " } },
      { ...base, health: { ...base.health, environment: "preview" } },
      { ...base, health: { ...base.health, cloudflareVersion: { id: deploymentId, tag } } },
      { ...base, version: { ...base.version, annotations: { "workers/tag": tag, "workers/message": "wrong" } } },
      {
        ...base,
        deployment: {
          ...base.deployment,
          versions: [
            ...base.deployment.versions,
            { version_id: "00000000-0000-0000-0000-000000000000", percentage: 0 },
          ],
        },
      },
    ];
    const { DB, env } = await fixture();
    for (const candidate of invalid) {
      expect(() => captureReleaseSql(candidate)).toThrow();
      expect(await registerVerifiedCaptureDeployment(env as never, candidate)).toMatchObject({ ok: false });
    }
    DB.exec(captureReleaseSql(base));
    // The release-side SQL creates only an admitted release; explicit HTTP/control enablement is still necessary.
    expect(await readTrustedCapture(env as never, scope)).toBeNull();
    expect(await enableProgressionCapture(env as never, scope)).toMatchObject({ ok: true });
    expect(await readTrustedCapture(env as never, scope)).toMatchObject({ evidence: `deployment:${deploymentId}` });
  });
});
