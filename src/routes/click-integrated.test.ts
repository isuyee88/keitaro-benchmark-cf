import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { independentFixture, runtimeOrigin, runtimeSecret } from "../lib/testing/independent-runtime-fixture";
import { createCt3 } from "../lib/ct3";
import { syncCampaignFlows } from "../lib/flow-config";
import { syncCampaignConfig } from "../lib/campaign-config";
import { adminRequest } from "../lib/testing/admin-request";
import { mutateCampaignClickApiToken } from "../lib/click-api-token";
import { resetLiveConfigCacheMemos } from "../lib/live-config-cache";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";

describe("Campaign link to independent runtime and primary capacity", () => {
  let fixture: Awaited<ReturnType<typeof independentFixture>>;
  let values: Map<string, string>;
  let putAttribution: ReturnType<typeof vi.fn>;
  const ct3 = createCt3();
  beforeEach(async () => {
    // Each in-memory D1 fixture represents a fresh Worker isolate with reused IDs.
    resetLiveConfigCacheMemos();
    fixture = await independentFixture("after_click", true);
    fixture.DB.raw.exec(`INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES(2,4);
      UPDATE flows SET offer_selection='after_click' WHERE id=2;
      UPDATE campaigns SET cost=1.25 WHERE id=1;`);
    values = new Map();
    fixture.env.DOMAIN_CONFIG_CACHE = {
      get: async (key: string) => values.get(key) ?? null,
      put: async (key: string, value: string) => {
        values.set(key, value);
      },
      delete: async (key: string) => {
        values.delete(key);
      },
    } as unknown as KVNamespace;
    fixture.env.UNIQUE_DO = {
      idFromName: () => "campaign",
      get: () => ({ isUnique: vi.fn().mockResolvedValue({ isUnique: true }) }),
    } as unknown as DurableObjectNamespace;
    putAttribution = vi.fn().mockResolvedValue({ status: "captured" });
    fixture.env.CLICK_CONTEXT_DO = {
      idFromName: () => "attribution",
      get: () => ({ putAttribution, putContext: vi.fn().mockResolvedValue({ status: "captured" }) }),
    } as unknown as DurableObjectNamespace;
    const campaign = await fixture.DB.prepare("SELECT * FROM campaigns WHERE id=1").first();
    await syncCampaignConfig(fixture.env.DOMAIN_CONFIG_CACHE, { ...campaign, id: "1" });
    await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, "1");
  });
  afterEach(() => fixture.DB.close());
  const click = async (token?: string) =>
    app.request(
      `${runtimeOrigin}/c/${token ?? (await ct3.sign(fixture.root, runtimeSecret))}`,
      { headers: { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" } },
      { ...fixture.env },
    );

  it("signs a Campaign without a default Offer when its active independent pool is runnable", async () => {
    const response = await adminRequest(
      "/api/admin/tracking-links",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ campaignId: "1", flowId: "2" }),
      },
      { ...fixture.env },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string };
    expect((await click(body.token)).status).toBe(302);
  });

  it("delivers an Offer-only independent Flow with one root click and cost", async () => {
    const response = await click();
    expect(response.status).toBe(302);
    const target = new URL(response.headers.get("location")!);
    expect(target.hostname).toBe("offer.example");
    const outboundClickId = decodeOutboundSubIdToUuid(target.searchParams.get("subid")!);
    expect(putAttribution).toHaveBeenCalledOnce();
    expect(putAttribution.mock.calls[0][0]).toMatchObject({
      clickId: outboundClickId,
      campaignId: "1",
      flowId: "2",
      offerId: "4",
      landingId: "",
    });
    expect(outboundClickId).not.toBe(fixture.root.clickId);
    expect(fixture.writeClick).toHaveBeenCalledTimes(1);
    expect(fixture.writeClick.mock.calls[0][0].doubles).toEqual([
      1,
      1.25,
      0,
      1,
      0,
      0,
      expect.any(Number),
      8, // d8 schema v8（#1187 起新增 d14–d16）
      0,
      0,
      302,
      expect.any(Number),
      1,
      // #1187 d14–d16 交付路径分段耗时（值来自已有 ph-* 检查点，不做精确断言）
      expect.any(Number),
      expect.any(Number),
      expect.any(Number),
    ]);
    expect(fixture.writeProgression).not.toHaveBeenCalled(); // Authority is installed separately.
  });

  it("returns the redirect while the attribution write is still in flight", async () => {
    let finish!: () => void;
    const pendingWrite = new Promise<"captured">((resolve) => {
      finish = () => resolve("captured");
    });
    putAttribution.mockReturnValue(pendingWrite);

    // Freeze the RPC deadline too: an awaited write must not appear nonblocking just because it timed out.
    const realSetTimeout = setTimeout;
    const realClearTimeout = clearTimeout;
    let guard: ReturnType<typeof setTimeout> | undefined;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const response = await Promise.race([
        click(),
        new Promise<never>((_, reject) => {
          guard = realSetTimeout(
            () => reject(new Error("redirect did not return while attribution was pending")),
            8000,
          );
        }),
      ]);
      expect(response.status).toBe(302);
      expect(putAttribution).toHaveBeenCalledOnce();
    } finally {
      if (guard) realClearTimeout(guard);
      finish();
      vi.useRealTimers();
    }
  });

  it.each(["paired", "independent"])(
    "%s delivery uses primary capacity fallback and signs the actual Offer",
    async (mode) => {
      fixture.DB.raw.exec("UPDATE offers SET conversion_cap_enabled=1,daily_cap=0,alternative_offer_id='5' WHERE id=4");
      if (mode === "paired") {
        fixture.DB.raw.exec(
          "DELETE FROM flow_offer_pool; UPDATE flows SET landing_offer_mode='paired',offer_id='4' WHERE id=2",
        );
        values.set("offer:4", JSON.stringify({ offerId: "4", url: "https://stale.example/", status: "active" }));
      }
      await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, "1");
      const response = await click();
      expect(response.status).toBe(302);
      const target = new URL(response.headers.get("location")!);
      expect(target.hostname).toBe("alternative.example");
      const outbound = target.searchParams.get("subid")!;
      if (mode === "paired") {
        // paired 行回落 click.ts 传统 offer 分支：出站是短引用，归因落在 DO。
        const attribution = putAttribution.mock.calls.at(-1)![0];
        expect(decodeOutboundSubIdToUuid(outbound)).toBe(attribution.clickId);
        expect(attribution).toMatchObject({ campaignId: "1", flowId: "2", offerId: "5" });
      } else {
        // independent 交付由 delivery runtime 生成出站目标：短引用 + 归因记录。
        expect(putAttribution).toHaveBeenCalledOnce();
        const attribution = putAttribution.mock.calls[0][0];
        expect(decodeOutboundSubIdToUuid(outbound)).toBe(attribution.clickId);
        expect(attribution).toMatchObject({ campaignId: "1", flowId: "2", offerId: "5" });
      }
      expect(fixture.writeClick).toHaveBeenCalledTimes(1);
      expect(fixture.writeClick.mock.calls[0][0].blobs[1]).toBe("5");
    },
  );

  it.each(["paired", "independent"])("applies a configured UA rule to %s click reporting", async (mode) => {
    fixture.DB.withSession = () => ({ prepare: fixture.DB.prepare, batch: fixture.DB.batch });
    if (mode === "paired") {
      fixture.DB.raw.exec(
        "DELETE FROM flow_offer_pool WHERE flow_id=2; UPDATE flows SET landing_offer_mode='paired',offer_id='4' WHERE id=2",
      );
    }
    const config = JSON.stringify([{ pattern: "qa-runner", enabled: true, comment: "fixture" }]);
    const flowPath = "/api/admin/flows/2";
    const load = () => adminRequest(flowPath, { method: "GET" }, { ...fixture.env });
    const before = (await (await load()).json()) as { row: { schema_revision: string } };
    const saved = await adminRequest(
      flowPath,
      {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ schema_revision: before.row.schema_revision, custom_bot_ua_patterns: config }),
      },
      { ...fixture.env },
    );
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await (await load()).json()).toMatchObject({ row: { custom_bot_ua_patterns: config } });
    const credentials = await mutateCampaignClickApiToken(fixture.env.DB, "1", "rotate");
    const run = (ua: string) =>
      app.request(
        `${runtimeOrigin}/click_api/v3?info=1&force_redirect_offer=1`,
        { headers: { authorization: `Bearer ${credentials!.token}`, "user-agent": ua } },
        fixture.env,
      );

    for (const [ua, bot] of [
      ["Mozilla/5.0 QA-Runner", true],
      ["Mozilla/5.0", false],
    ] as const) {
      fixture.writeClick.mockClear();
      const response = await run(ua);
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        status: string;
        info: { is_bot: boolean; sub_id: string; url: string };
      };
      expect(body.status).toBe("302");
      expect(new URL(body.info.url).hostname).toBe("offer.example");
      expect(body.info.is_bot).toBe(bot);
      expect(fixture.writeClick).toHaveBeenCalledTimes(1);
      const point = fixture.writeClick.mock.calls[0][0];
      expect(point.blobs[0]).toBe(body.info.sub_id);
      expect(point.blobs[9]).toBe(bot ? "1" : "0");
      expect(point.doubles[1]).toBe(1.25);
    }
  });

  it("applies a saved global catalog and its later disable to warm Campaign clicks", async () => {
    fixture.DB.withSession = () => ({ prepare: fixture.DB.prepare, batch: fixture.DB.batch });
    const credentials = await mutateCampaignClickApiToken(fixture.env.DB, "1", "rotate");
    const run = () =>
      app.request(
        `${runtimeOrigin}/click_api/v3?info=1&force_redirect_offer=1`,
        { headers: { authorization: `Bearer ${credentials!.token}`, "user-agent": "node" } },
        fixture.env,
      );
    expect(await (await run()).json()).toMatchObject({ status: "302", info: { is_bot: false } });
    for (const enabled of [true, false]) {
      const rules = [
        {
          id: "exact-node",
          pattern: "node",
          match: "exact",
          enabled,
          category: "tool",
          source: "fixture",
          comment: "editor-only note",
        },
      ];
      const saved = await adminRequest(
        "/api/admin/settings/bots",
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ uaRules: rules }),
        },
        fixture.env as unknown as Record<string, unknown>,
      );
      expect(saved.status).toBe(200);
      const reloaded = await adminRequest("/api/admin/settings", {}, fixture.env as unknown as Record<string, unknown>);
      expect(await reloaded.json()).toMatchObject({ settings: { bots: { uaRules: rules } } });
      fixture.writeClick.mockClear();
      expect(await (await run()).json()).toMatchObject({ status: "302", info: { is_bot: enabled } });
      const point = fixture.writeClick.mock.calls[0][0];
      expect(point.blobs[9]).toBe(enabled ? "1" : "0");
      const reasons = JSON.parse(point.blobs[18]).bot_reason ?? [];
      expect(reasons.includes("list:ua")).toBe(enabled);
    }
  });

  it("ignores an unpublished KV pointer but rejects a missing live immutable version without Offer fallback", async () => {
    const flows = JSON.parse(values.get("flows:1")!);
    delete flows[0].flowVersionId;
    values.set("flows:1", JSON.stringify(flows));
    expect((await click()).status).toBe(302);
    fixture.writeClick.mockClear();
    await fixture.DB.prepare(
      "UPDATE flows SET schema_revision='55555555-5555-4555-8555-555555555555' WHERE id=2",
    ).run();
    expect((await click()).status).toBe(503);
    expect(fixture.writeClick).not.toHaveBeenCalled();
  });

  it.each(["paired", "independent"].flatMap((mode) => ["301", "302", "meta", "js"].map((kind) => [mode, kind])))(
    "Click API wraps the actual %s %s Offer destination and records one click",
    async (mode, kind) => {
      fixture.DB.withSession = () => ({ prepare: fixture.DB.prepare, batch: fixture.DB.batch });
      await fixture.DB.prepare("UPDATE offers SET redirect_type=? WHERE id=4").bind(kind).run();
      if (mode === "paired") {
        await fixture.DB.prepare("UPDATE flows SET landing_offer_mode='paired',offer_id='4' WHERE id=2").run();
        await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, "1");
      }
      const credentials = await mutateCampaignClickApiToken(fixture.env.DB, "1", "rotate");
      const response = await app.request(
        `${runtimeOrigin}/click_api/v3?info=1&force_redirect_offer=1`,
        { headers: { authorization: `Bearer ${credentials!.token}`, "user-agent": "Mozilla/5.0" } },
        fixture.env,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("set-cookie")).toBeNull();
      const body = (await response.json()) as {
        body: string;
        status: string;
        info: { url: string; token: string; sub_id: string; offer_id: number[] };
      };
      expect(body.status).toBe(kind === "301" || kind === "302" ? kind : "200");
      expect(body.body).toBe(body.info.url);
      const target = new URL(body.info.url);
      expect(target.hostname).toBe("offer.example");
      expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(body.info.sub_id);
      expect(await ct3.verify(body.info.token, runtimeSecret, "")).toMatchObject({
        campaignId: "1",
        flowId: "2",
        offerId: "4",
        clickId: body.info.sub_id,
      });
      expect(body.info.offer_id).toEqual([4]);
      expect(fixture.writeClick).toHaveBeenCalledTimes(1);
      expect(fixture.writeClick.mock.calls[0][0].blobs[0]).toBe(body.info.sub_id);
    },
  );

  it("Click API treats the origin Landing as metadata when no Flow matches", async () => {
    fixture.DB.withSession = () => ({ prepare: fixture.DB.prepare, batch: fixture.DB.batch });
    await fixture.DB.prepare("UPDATE campaigns SET default_offer_id='4' WHERE id=1").run();
    await fixture.DB.prepare("UPDATE flows SET state='disabled' WHERE id=2").run();
    await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, "1");
    values.set("landing:3", "<h1>Origin Landing must not be served</h1>");
    const credentials = await mutateCampaignClickApiToken(fixture.env.DB, "1", "rotate");
    const response = await app.request(
      `${runtimeOrigin}/click_api/v3?info=1&landing_id=3`,
      { headers: { authorization: `Bearer ${credentials!.token}` } },
      fixture.env,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      body: string;
      status: string;
      info: { token: string; origin_landing_id: number; landing_id: number | null; offer_id: number[] };
    };
    expect(body.status).toBe("302");
    expect(body.body).not.toContain("Origin Landing must not be served");
    expect(body.info).toMatchObject({ origin_landing_id: 3, landing_id: null, offer_id: [4] });
    expect(await ct3.verify(body.info.token, runtimeSecret, "")).toMatchObject({ landingId: "", offerId: "4" });
    expect(fixture.writeClick).toHaveBeenCalledTimes(1);
    expect(fixture.writeClick.mock.calls[0][0].blobs[3]).toBe("");
  });

  it("Click API preserves the paired Offer failure when its saved URL is malformed", async () => {
    fixture.DB.withSession = () => ({ prepare: fixture.DB.prepare, batch: fixture.DB.batch });
    await fixture.DB.prepare("UPDATE offers SET url='https://' WHERE id=4").run();
    await fixture.DB.prepare("UPDATE flows SET landing_offer_mode='paired',offer_id='4' WHERE id=2").run();
    await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, "1");
    const credentials = await mutateCampaignClickApiToken(fixture.env.DB, "1", "rotate");
    const response = await app.request(
      `${runtimeOrigin}/click_api/v3?info=1&force_redirect_offer=1`,
      { headers: { authorization: `Bearer ${credentials!.token}` } },
      fixture.env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
    const body = (await response.json()) as { body: string; status: string; headers: string[] };
    expect(body.status).toBe("404");
    expect(body.body).toBe("");
    expect(body).not.toHaveProperty("info");
    expect(body.headers.some((header) => /^(?:location:|set-cookie:\s*ct=)/i.test(header))).toBe(false);
    expect(fixture.writeClick).not.toHaveBeenCalled();
  });

  it("preserves a small positive CPC when the JavaScript number uses exponent notation", async () => {
    await fixture.DB.prepare("UPDATE campaigns SET cost=? WHERE id=1").bind(0.00000001).run();
    const campaign = await fixture.DB.prepare("SELECT * FROM campaigns WHERE id=1").first();
    await syncCampaignConfig(fixture.env.DOMAIN_CONFIG_CACHE, { ...campaign, id: "1" });
    const response = await click();
    expect(response.status).toBe(302);
    expect(new URL(response.headers.get("location")!).searchParams.get("cost")).toBe("0.00000001");
    expect(fixture.writeClick.mock.calls[0][0].doubles[1]).toBe(0.00000001);
  });

  it("uses the D1 creation boundary for a new Flow's all-time limit", async () => {
    fixture.env.ANALYTICS_SQL = { query: vi.fn().mockResolvedValue({ data: [] }) } as unknown as AnalyticsSQLBinding;
    await fixture.DB.prepare("UPDATE flows SET filters=?,created_at=? WHERE id=2")
      .bind(
        JSON.stringify({
          version: 2,
          mode: "AND",
          rows: [{ type: "limit_clicks", mode: "IS", match: "exact", values: ["10"], window: "all_time" }],
        }),
        new Date().toISOString(),
      )
      .run();
    await syncCampaignFlows(fixture.env.DOMAIN_CONFIG_CACHE, fixture.DB, "1");
    const token = await ct3.sign({ ...fixture.root, flowId: "" }, runtimeSecret);
    expect((await click(token)).status).toBe(302);
  });
});
