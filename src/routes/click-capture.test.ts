import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { independentFixture, runtimeOrigin, runtimeSecret } from "../lib/testing/independent-runtime-fixture";
import { adminRequest } from "../lib/testing/admin-request";
import { createCt3 } from "../lib/ct3";
import { syncCampaignConfig } from "../lib/campaign-config";
import { syncCampaignFlows } from "../lib/flow-config";
import { enableProgressionCapture, registerVerifiedCaptureDeployment } from "../lib/progression-capture";

vi.mock("../lib/landing-cta", () => ({
  rewriteLandingCta: (_html: string, url: string) => new Response(JSON.stringify({ url })),
}));

const versionId = "11111111-1111-4111-8111-111111111111";
const deploymentId = "22222222-2222-4222-8222-222222222222";
const tag = `gh-${"a".repeat(40)}`;
const message = "verified integration release";
const scope = { campaignId: "1", flowId: "2" };
const controlPath = "/api/admin/analytics/progression/capture/1/2";

describe("trusted business capture through the real Campaign and CTA routes", () => {
  let f: Awaited<ReturnType<typeof independentFixture>>;
  beforeEach(async () => {
    f = await independentFixture("after_click");
    f.DB.withSession = vi.fn(() => ({ prepare: f.DB.prepare, batch: f.DB.batch }));
    f.DB.exec(`UPDATE flows SET offer_selection='after_click' WHERE id=2;
      INSERT INTO flow_landing_pool(flow_id,landing_id) VALUES(2,3);
      INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES(2,4);
      INSERT INTO app_settings(key,value) VALUES('privacy','{"allowCollectingData":true}');`);
    f.env.CF_VERSION_METADATA = { id: versionId, tag, timestamp: "2026-11-10T00:00:00.000Z" };
    f.env.ADMIN_RATE_LIMITER = { limit: vi.fn().mockResolvedValue({ success: true }) };
    const values = new Map<string, string>();
    f.env.DOMAIN_CONFIG_CACHE = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => {
        values.set(key, value);
      },
    } as unknown as KVNamespace;
    f.env.UNIQUE_DO = {
      idFromName: () => "campaign",
      get: () => ({ isUnique: vi.fn().mockResolvedValue({ isUnique: true }) }),
    } as unknown as DurableObjectNamespace;
    const campaign = await f.DB.prepare("SELECT * FROM campaigns WHERE id=1").first();
    await syncCampaignConfig(f.env.DOMAIN_CONFIG_CACHE, { ...campaign, id: "1" });
    await syncCampaignFlows(f.env.DOMAIN_CONFIG_CACHE, f.DB, "1");
    expect(
      await registerVerifiedCaptureDeployment(f.env, {
        deployment: { id: deploymentId, versions: [{ version_id: versionId, percentage: 100 }] },
        version: { id: versionId, annotations: { "workers/tag": tag, "workers/message": message } },
        expectedTag: tag,
        expectedMessage: message,
        health: { status: "ok", environment: "prod", db: "1.30.0", cloudflareVersion: { id: versionId, tag } },
      }),
    ).toEqual({ ok: true });
  });
  afterEach(() => {
    f.DB.close();
    vi.restoreAllMocks();
  });

  async function entry() {
    const token = await createCt3().sign(f.root, runtimeSecret);
    const response = await app.request(`${runtimeOrigin}/c/${token}`, {}, f.env);
    expect(response.status).toBe(200);
    return ((await response.json()) as { url: string }).url;
  }
  async function cta(url: string) {
    const response = await app.request(url, {}, f.env);
    expect(response.status).toBe(302);
    return response;
  }
  async function enable() {
    expect(await enableProgressionCapture(f.env, scope)).toEqual({ ok: true });
  }

  it("requires explicit authenticated scope enablement and records only LP/Offer progression at CTA", async () => {
    expect((await app.request(`${controlPath}/enable`, { method: "POST" }, f.env)).status).toBe(401);
    const enabled = await adminRequest(`${controlPath}/enable`, { method: "POST" }, { ...f.env });
    expect(enabled.status).toBe(200);
    expect(enabled.headers.get("cache-control")).toBe("no-store");
    await cta(await entry());
    expect(f.writeClick).toHaveBeenCalledTimes(1);
    expect(f.writeProgression).toHaveBeenCalledTimes(2);
    const [landing, offer] = f.writeProgression.mock.calls.map(([point]) => point);
    expect(landing.blobs[1]).toBe("landing_view");
    expect(offer.blobs[1]).toBe("offer_visit");
    expect(offer.blobs[3]).toBe(landing.blobs[3]);
    expect(offer.blobs[11]).toBe(landing.blobs[11]);
    expect(offer.blobs[11]).toMatch(/^business:[0-9a-f-]{36}$/);
    expect(offer.doubles).toEqual([1, 1]);
  });

  it("does not infer capture from a verified deployment alone", async () => {
    await cta(await entry());
    expect(f.writeClick).toHaveBeenCalledTimes(1);
    expect(f.writeProgression).not.toHaveBeenCalled();
  });

  it("stops a previously issued CTA after a primary privacy change despite stale KV", async () => {
    await enable();
    const url = await entry();
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
    f.DB.exec(`UPDATE app_settings SET value='{"allowCollectingData":false}' WHERE key='privacy'`);
    await cta(url);
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
    await entry();
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
  });

  it("preserves navigation without capture when the serving version was not admitted", async () => {
    await enable();
    f.env.CF_VERSION_METADATA = { ...f.env.CF_VERSION_METADATA, id: deploymentId };
    await cta(await entry());
    expect(f.writeClick).toHaveBeenCalledTimes(1);
    expect(f.writeProgression).not.toHaveBeenCalled();
  });

  it("keeps an old CTA outside new schema capture while new entries use the live revision despite stale KV", async () => {
    await enable();
    const url = await entry();
    const oldSnapshot = await f.env.DOMAIN_CONFIG_CACHE.get("flows:1");
    f.DB.exec(`UPDATE flows SET schema_revision='55555555-5555-4555-8555-555555555555' WHERE id=2`);
    await syncCampaignFlows(f.env.DOMAIN_CONFIG_CACHE, f.DB, "1");
    await f.env.DOMAIN_CONFIG_CACHE.put("flows:1", oldSnapshot!);
    await enable();
    await cta(url);
    expect(f.writeProgression).toHaveBeenCalledTimes(1);
    await entry();
    expect(f.writeProgression).toHaveBeenCalledTimes(2);
    expect(f.writeProgression.mock.calls[1][0].blobs[11]).not.toBe(f.writeProgression.mock.calls[0][0].blobs[11]);
  });

  it("disables an active scope through the authenticated mounted control route", async () => {
    await enable();
    const response = await adminRequest(`${controlPath}/disable`, { method: "POST" }, { ...f.env });
    expect(response.status).toBe(200);
    await cta(await entry());
    expect(f.writeProgression).not.toHaveBeenCalled();
  });
});
