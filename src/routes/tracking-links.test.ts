import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createCt3 } from "../lib/ct3";
import { decodeOutboundSubIdToUuid } from "../lib/crockford-base32";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { syncCampaignFlows } from "../lib/flow-config";
import { attachFlows } from "../lib/campaign-flows";
import { syncCampaignConfig } from "../lib/campaign-config";
import { independentFixture } from "../lib/testing/independent-runtime-fixture";
import { mutateCampaignClickApiToken } from "../lib/click-api-token";
import { loadLiveClickConfig } from "../lib/live-click-config";
import { resetLiveConfigCacheMemos } from "../lib/live-config-cache";
import { saveFlowRuntimeVersion, saveLandingRuntimeVersion } from "../lib/runtime-versions";

const SECRET = "test-admin-secret-0123456789abcdef";
const CLICK_SECRET = "test-click-secret";
let AUTH: { headers: { authorization: string } };
let DB: any;
let KV: any;

beforeAll(async () => {
  const { token } = await signJwt("admin", SECRET);
  AUTH = { headers: { authorization: `Bearer ${token}` } };
});

beforeEach(async () => {
  resetLiveConfigCacheMemos();
  DB = await createTestD1();
  const store = new Map<string, string>();
  KV = {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  };
});
afterEach(() => {
  vi.useRealTimers();
  DB?.close();
});

function env() {
  return {
    DB,
    ADMIN_JWT_SECRET: SECRET,
    CLICK_TOKEN_SECRET: CLICK_SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: "",
    DOMAIN_CONFIG_CACHE: KV,
    CLICK_AE: { writeDataPoint: vi.fn() },
    UNIQUE_DO: {
      idFromName: () => "1",
      get: () => ({ isUnique: async () => ({ isUnique: true, dupe: "ip_ua" }) }),
    },
  } as any;
}

async function call(path: string, body?: unknown) {
  return app.request(
    path,
    {
      method: "POST",
      headers: { ...AUTH.headers, "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    },
    env(),
  );
}

async function seedCampaignAndOffer(opts: { defaultOffer?: boolean } = {}) {
  // #60：id 为 INTEGER 自增（直插绑数字）；default_offer_id 引用列保持 TEXT。
  await DB.prepare("INSERT INTO offers (id, name, url) VALUES (?, ?, ?)")
    .bind(1, "Offer 1", "https://offer.example/landing")
    .run();
  await DB.prepare("INSERT INTO campaigns (id, name, default_offer_id) VALUES (?, ?, ?)")
    .bind(1, "Campaign 1", opts.defaultOffer === false ? null : "1")
    .run();
}

async function seedFlow(
  opts: {
    campaignId?: string;
    state?: string;
    archivedAt?: string | null;
    directUrl?: string | null;
    actionType?: string | null;
    flowType?: 0 | 1 | 2;
  } = {},
) {
  await DB.prepare(
    "INSERT INTO flows (id, campaign_id, name, state, archived_at, direct_url, action_type, action_payload, is_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  )
    .bind(
      1,
      opts.campaignId ?? "1",
      "Flow 1",
      opts.state ?? "active",
      opts.archivedAt ?? null,
      opts.directUrl ?? null,
      opts.actionType ?? null,
      "Campaign action",
      opts.flowType ?? 0,
    )
    .run();
  await publishCampaign();
}

async function publishCampaign() {
  const campaign = await DB.prepare("SELECT * FROM campaigns WHERE id = 1").first();
  await syncCampaignConfig(KV, { ...campaign, id: String(campaign.id) });
  await syncCampaignFlows(KV, DB, "1");
}

describe("POST /api/admin/tracking-links", () => {
  it.each([{}, { offerId: "", flowId: "", landingId: "", sourceId: "", variant: "" }])(
    "returns a stable readable Campaign entry without a public token: %j",
    async (selection) => {
      await seedCampaignAndOffer();
      const response = await call("/api/admin/tracking-links", { campaignId: "1", ...selection });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        url: "http://localhost/c/1",
        token: null,
        campaignId: "1",
        offerId: "1",
      });
    },
  );

  it.each(["inactive", "archived"])("does not issue an entry for %s Campaigns", async (state) => {
    await seedCampaignAndOffer();
    if (state === "archived") await DB.prepare("UPDATE campaigns SET archived_at='2026-11-13' WHERE id=1").run();
    else await DB.prepare("UPDATE campaigns SET state=? WHERE id=1").bind(state).run();
    expect((await call("/api/admin/tracking-links", { campaignId: "1" })).status).toBe(404);
  });

  it("appends selected outbound macros to the stable public entry (#438)", async () => {
    await seedCampaignAndOffer();
    const response = await call("/api/admin/tracking-links", {
      campaignId: "1",
      macros: ["keyword", "cost", "sub_id_1"],
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      url: string;
      token: string | null;
      macros?: string[];
    };
    expect(body.token).toBeNull();
    expect(body.macros).toEqual(["keyword", "cost", "sub_id_1"]);
    expect(body.url).toBe("http://localhost/c/1?keyword={keyword}&cost={cost}&sub_id_1={sub_id_1}");
  });

  it("returns the same macro link for an explicit signed entry while keeping the token (#438)", async () => {
    await seedCampaignAndOffer();
    const response = await call("/api/admin/tracking-links", {
      campaignId: "1",
      offerId: "1",
      macros: ["keyword"],
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { url: string; token: string; macros?: string[] };
    expect(body.token).toBeTruthy();
    expect(body.url).toBe(`http://localhost/c/${body.token}?keyword={keyword}`);
  });

  it("rejects an unknown or duplicate outbound macro with 400 (#438)", async () => {
    await seedCampaignAndOffer();
    expect((await call("/api/admin/tracking-links", { campaignId: "1", macros: ["url"] })).status).toBe(400);
    expect((await call("/api/admin/tracking-links", { campaignId: "1", macros: ["keyword", "keyword"] })).status).toBe(
      400,
    );
  });

  it.each([{ offerId: "1" }, { landingId: "7" }, { variant: "blue" }, { sourceId: "ads" }])(
    "preserves explicit nonempty selection in a legacy signed entry: %j",
    async (selection) => {
      await seedCampaignAndOffer();
      const response = await call("/api/admin/tracking-links", { campaignId: "1", ...selection });
      expect(response.status).toBe(200);
      const body = (await response.json()) as { token: string; url: string };
      expect(body.url).toBe(`http://localhost/c/${body.token}`);
      expect(await createCt3().verify(body.token, CLICK_SECRET, "")).toMatchObject({ campaignId: "1", ...selection });
    },
  );

  it("does not issue an unusable paused default Offer, but permits a runnable Flow fallback", async () => {
    await seedCampaignAndOffer();
    await DB.prepare("UPDATE offers SET status='paused' WHERE id=1").run();
    expect((await call("/api/admin/tracking-links", { campaignId: "1" })).status).toBe(400);
    expect((await call("/api/admin/tracking-links", { campaignId: "1", offerId: "1" })).status).toBe(404);
    await seedFlow({ directUrl: "https://direct.example/entry" });
    const response = await call("/api/admin/tracking-links", { campaignId: "1" });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ url: "http://localhost/c/1", token: null });
  });

  it.each(["missing", "paused", "archived"])(
    "reports the default Flow's %s Offer instead of hiding it behind the Campaign default",
    async (state) => {
      await seedCampaignAndOffer();
      await seedFlow({ flowType: 1 });
      await DB.prepare("UPDATE flows SET offer_id='3' WHERE id=1").run();
      if (state !== "missing") {
        await DB.prepare(
          "INSERT INTO offers(id,name,url,status,archived_at) VALUES(3,'Broken','https://broken.example',?,?)",
        )
          .bind(state === "paused" ? "paused" : "active", state === "archived" ? "2026-11-13" : null)
          .run();
      }
      const response = await call("/api/admin/tracking-links", { campaignId: "1" });
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ readiness: { flowId: "1", targetType: "offer", targetId: "3" } });
    },
  );

  it.each(
    ["paired", "independent"].flatMap((mode) => ["missing", "paused", "archived"].map((state) => ({ mode, state }))),
  )("reports unavailable Landing IDs in a $mode default Flow ($state)", async ({ mode, state }) => {
    await seedCampaignAndOffer();
    await seedFlow({ flowType: 1 });
    await DB.prepare("INSERT INTO landings(id,name,html) VALUES(99,'Unavailable','<p>Landing</p>')").run();
    if (mode === "paired")
      await DB.prepare(
        "INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight) VALUES('1','99','1',100)",
      ).run();
    else {
      await DB.prepare("UPDATE flows SET landing_offer_mode='independent' WHERE id=1").run();
      await DB.prepare("INSERT INTO flow_landing_pool(flow_id,landing_id) VALUES('1','99')").run();
      await DB.prepare("INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES('1','1')").run();
    }
    if (state === "missing") await DB.prepare("DELETE FROM landings WHERE id=99").run();
    else if (state === "paused") await DB.prepare("UPDATE landings SET state='paused' WHERE id=99").run();
    else await DB.prepare("UPDATE landings SET archived_at='2026-11-13' WHERE id=99").run();
    const response = await call("/api/admin/tracking-links", { campaignId: "1" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ readiness: { flowId: "1", targetType: "landing", targetId: "99" } });
  });

  it.each([0, 2] as const)("does not hide broken active Flow targets behind filters (type=%s)", async (flowType) => {
    await seedCampaignAndOffer();
    await seedFlow({ flowType });
    await DB.prepare("UPDATE flows SET offer_id='99',filters=? WHERE id=1")
      .bind(JSON.stringify([{ field: "country", operator: "in", values: ["US"] }]))
      .run();
    const response = await call("/api/admin/tracking-links", { campaignId: "1" });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ readiness: { flowId: "1", targetType: "offer", targetId: "99" } });
  });

  it("keeps an empty explicit Flow's valid Campaign-default fallback", async () => {
    await seedCampaignAndOffer();
    await seedFlow();
    expect((await call("/api/admin/tracking-links", { campaignId: "1", flowId: "1" })).status).toBe(200);
  });

  // Signing authorizes a (Flow, Campaign) pair. Doing that through `flows.campaign_id` — a derived
  // mirror that names one arbitrary link — rejects a shared Flow in every Campaign except the one
  // the mirror happens to name, even though the hot path serves it there.
  it.each([
    { label: "explicit Flow", body: { campaignId: "2", flowId: "1" } },
    { label: "Campaign-default fallback", body: { campaignId: "2" } },
  ])("signs a shared Flow from a Campaign the mirror does not name: $label", async ({ body }) => {
    await seedCampaignAndOffer();
    await DB.prepare("INSERT INTO campaigns (id, name) VALUES (2, 'Campaign 2')").run();
    await seedFlow({ directUrl: "https://direct.example/shared" });
    await DB.prepare("UPDATE flows SET campaign_id = NULL WHERE id = 1").run();
    await attachFlows(DB, "1", ["1", "2"]);
    // Campaign 1 is deliberately the mirror owner; Campaign 2 is the one that used to 404.
    expect((await DB.prepare("SELECT campaign_id FROM flows WHERE id = 1").first()) as any).toMatchObject({
      campaign_id: "1",
    });
    expect((await call("/api/admin/tracking-links", body)).status).toBe(200);
  });

  it.each([
    { flowOfferId: "3", destination: "https://flow.example/selected" },
    { flowOfferId: null, destination: "https://fallback.example/signed" },
  ])("redirects an explicit signed link to $destination when Flow Offer is $flowOfferId", async (testCase) => {
    await seedCampaignAndOffer();
    await DB.prepare("INSERT INTO offers (id, name, url) VALUES (2, ?, ?), (3, ?, ?)")
      .bind("Signed fallback", "https://fallback.example/signed", "Flow Offer", "https://flow.example/selected")
      .run();
    await DB.prepare("INSERT INTO flows (id, campaign_id, name, offer_id) VALUES (1, '1', 'Flow 1', ?)")
      .bind(testCase.flowOfferId)
      .run();

    const selection = { campaignId: "1", flowId: "1", offerId: "2" };
    const issued = await call("/api/admin/tracking-links", selection);
    expect(issued.status).toBe(200);
    const { url, token } = (await issued.json()) as { url: string; token: string };
    expect(url).toBe(`http://localhost/c/${token}`);
    expect(await createCt3().verify(token, CLICK_SECRET, "")).toMatchObject(selection);

    const click = await app.request(url, {}, env());
    expect(click.status).toBe(302);
    const location = new URL(click.headers.get("location")!);
    expect(`${location.origin}${location.pathname}`).toBe(testCase.destination);
  });

  it("does not require a KV publication to issue a runnable D1 Flow entry", async () => {
    await seedCampaignAndOffer();
    await seedFlow({ actionType: "show_text" });
    await KV.delete("flows:1");
    const response = await call("/api/admin/tracking-links", { campaignId: "1" });
    expect(response.status).toBe(200);
  });

  it("匿名 → 401", async () => {
    const res = await app.request("/api/admin/tracking-links", { method: "POST", body: "{}" }, env());
    expect(res.status).toBe(401);
  });

  it("按 campaign 默认 offer 签发 → /c/<可验签 token>", async () => {
    await seedCampaignAndOffer();
    await seedFlow();
    const res = await call("/api/admin/tracking-links", { campaignId: "1", flowId: "1" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as any;
    expect(body.url).toMatch(/^http:\/\/localhost\/c\/.+/);
    expect(body.campaignId).toBe("1");
    expect(body.offerId).toBe("1");

    const token = body.url.split("/c/")[1];
    const payload = await createCt3().verify(token, CLICK_SECRET, "");
    expect(payload).toMatchObject({ campaignId: "1", offerId: "1", flowId: "1" });
    expect(payload?.clickId).toBeTruthy();
  });

  it("签发时可绑定 sourceId，写入 token 供点击回退使用", async () => {
    await seedCampaignAndOffer();
    const res = await call("/api/admin/tracking-links", { campaignId: "1", sourceId: "fb-ads" });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    const payload = await createCt3().verify(body.url.split("/c/")[1], CLICK_SECRET, "");
    expect(payload?.sourceId).toBe("fb-ads");
  });

  it("显式 offerId 优先；campaign 无默认 offer 且未传 → 400", async () => {
    await seedCampaignAndOffer({ defaultOffer: false });
    const missing = await call("/api/admin/tracking-links", { campaignId: "1" });
    expect(missing.status).toBe(400);
    expect(((await missing.json()) as any).error).toContain("offerId");

    const ok = await call("/api/admin/tracking-links", { campaignId: "1", offerId: "1" });
    expect(ok.status).toBe(200);
  });

  it("campaign/offer 不存在 → 404；body 非法 → 400", async () => {
    expect((await call("/api/admin/tracking-links", { campaignId: "nope" })).status).toBe(404);

    await seedCampaignAndOffer();
    const noOffer = await call("/api/admin/tracking-links", { campaignId: "1", offerId: "nope" });
    expect(noOffer.status).toBe(404);

    const bad = await call("/api/admin/tracking-links", { campaignId: "" });
    expect(bad.status).toBe(400);
  });

  it.each([false, true])("Direct URL 无默认 Offer 可签发并真实点击（显式 flow=%s）", async (bindFlow) => {
    await seedCampaignAndOffer({ defaultOffer: false });
    await seedFlow({ directUrl: "https://direct.example/entry" });
    await publishCampaign();

    const issued = await call("/api/admin/tracking-links", { campaignId: "1", ...(bindFlow ? { flowId: "1" } : {}) });
    expect(issued.status).toBe(200);
    const body = (await issued.json()) as any;
    if (bindFlow) {
      const payload = await createCt3().verify(body.token, CLICK_SECRET, "");
      expect(payload).toMatchObject({ campaignId: "1", offerId: "", flowId: "1" });
    } else expect(body).toMatchObject({ url: "http://localhost/c/1", token: null });
    const click = await app.request(body.url, { headers: { "user-agent": "Mozilla/5.0" } }, env());
    expect(click.status).toBe(302);
    const target = new URL(click.headers.get("location")!);
    expect(`${target.origin}${target.pathname}`).toBe("https://direct.example/entry");
  });

  it.each([false, true])("Action 无默认 Offer 可签发并真实点击（显式 flow=%s）", async (bindFlow) => {
    await seedCampaignAndOffer({ defaultOffer: false });
    await seedFlow({ actionType: "show_text" });
    await publishCampaign();

    const issued = await call("/api/admin/tracking-links", { campaignId: "1", ...(bindFlow ? { flowId: "1" } : {}) });
    expect(issued.status).toBe(200);
    const body = (await issued.json()) as any;
    const click = await app.request(body.url, { headers: { "user-agent": "Mozilla/5.0" } }, env());
    expect(click.status).toBe(200);
    expect(await click.text()).toBe("Campaign action");
  });

  it.each([{ directUrl: "https://direct.example/default" }, { actionType: "show_text" }])(
    "显式 Default Flow 链接不被竞争 Regular Flow 改写：%j",
    async (target) => {
      await seedCampaignAndOffer({ defaultOffer: false });
      await seedFlow({ ...target, flowType: 1 });
      await DB.prepare("INSERT INTO flows (id, campaign_id, name, direct_url) VALUES (2, '1', 'Regular', ?)")
        .bind("https://regular.example/entry")
        .run();
      await publishCampaign();

      const issued = await call("/api/admin/tracking-links", { campaignId: "1", flowId: "1" });
      expect(issued.status).toBe(200);
      const body = (await issued.json()) as any;
      const click = await app.request(body.url, { headers: { "user-agent": "Mozilla/5.0" } }, env());
      if (target.directUrl) {
        expect(click.status).toBe(302);
        const destination = new URL(click.headers.get("location")!);
        expect(`${destination.origin}${destination.pathname}`).toBe(target.directUrl);
      } else {
        expect(click.status).toBe(200);
        expect(await click.text()).toBe("Campaign action");
      }

      const campaignLink = await call("/api/admin/tracking-links", { campaignId: "1" });
      const campaignClick = await app.request(((await campaignLink.json()) as any).url, {}, env());
      expect(campaignClick.status).toBe(302);
      expect(new URL(campaignClick.headers.get("location")!).host).toBe("regular.example");
    },
  );

  it.each([{ campaignId: "2" }, { state: "inactive" }, { archivedAt: "2026-11-09T00:00:00Z" }])(
    "显式 Flow 不属于当前 Campaign 或不可用时拒绝签发：%j",
    async (flow) => {
      await seedCampaignAndOffer();
      await seedFlow(flow);
      const issued = await call("/api/admin/tracking-links", { campaignId: "1", flowId: "1" });
      expect(issued.status).toBe(404);
    },
  );

  it("不存在的显式 Flow 拒绝签发，不能静默改走默认 Offer", async () => {
    await seedCampaignAndOffer();
    const issued = await call("/api/admin/tracking-links", { campaignId: "1", flowId: "missing" });
    expect(issued.status).toBe(404);
  });

  it.each([
    { state: "inactive", directUrl: "https://direct.example/entry" },
    { archivedAt: "2026-11-09T00:00:00Z", directUrl: "https://direct.example/entry" },
    { directUrl: "http://direct.example/entry" },
    { directUrl: "https://localhost/entry" },
    { actionType: "unknown" },
    {},
  ])("无默认 Offer 且 Flow 没有可运行目标时拒绝签发：%j", async (flow) => {
    await seedCampaignAndOffer({ defaultOffer: false });
    await seedFlow(flow);
    const issued = await call("/api/admin/tracking-links", { campaignId: "1" });
    expect(issued.status).toBe(400);
  });

  it("可运行 Direct Flow 不掩盖显式 Offer 的拼写错误", async () => {
    await seedCampaignAndOffer({ defaultOffer: false });
    await seedFlow({ directUrl: "https://direct.example/entry" });
    const issued = await call("/api/admin/tracking-links", { campaignId: "1", offerId: "missing" });
    expect(issued.status).toBe(404);
  });

  it.each(["top", "row"])(
    "Flow's %s Offer permits signing without a Campaign default, with selection at click time",
    async (target) => {
      await seedCampaignAndOffer({ defaultOffer: false });
      await seedFlow();
      if (target === "top") await DB.prepare("UPDATE flows SET offer_id = '1' WHERE id = 1").run();
      else await DB.prepare("INSERT INTO flow_schema_rows (flow_id, offer_id, weight) VALUES ('1', '1', 100)").run();
      await KV.put("offer:1", JSON.stringify({ offerId: "1", url: "https://offer.example/landing" }));
      await publishCampaign();
      for (const flowId of ["", "1"]) {
        const issued = await call("/api/admin/tracking-links", { campaignId: "1", flowId });
        expect(issued.status).toBe(200);
        const body = (await issued.json()) as { token: string | null; url: string };
        if (flowId)
          expect(await createCt3().verify(body.token!, CLICK_SECRET, "")).toMatchObject({ offerId: "", flowId });
        else expect(body).toMatchObject({ url: "http://localhost/c/1", token: null });
        const clicked = await app.request(body.url, {}, env());
        expect(clicked.status).toBe(302);
        expect(new URL(clicked.headers.get("location")!).host).toBe("offer.example");
      }
    },
  );

  it("same-origin legacy Direct falls through to a legal Action consistently in signing and clicks", async () => {
    await seedCampaignAndOffer({ defaultOffer: false });
    await seedFlow({ directUrl: "https://tracker.test/loop", actionType: "show_text" });
    await publishCampaign();
    const issued = await call("https://tracker.test/api/admin/tracking-links", { campaignId: "1", flowId: "1" });
    expect(issued.status).toBe(200);
    const { url } = (await issued.json()) as { url: string };
    const clicked = await app.request(url, {}, env());
    expect(clicked.status).toBe(200);
    expect(await clicked.text()).toBe("Campaign action");
  });

  it("a stale Campaign default does not block its standalone Flow, while an explicit missing Offer still fails", async () => {
    await seedCampaignAndOffer({ defaultOffer: false });
    await DB.prepare("UPDATE campaigns SET default_offer_id = 'missing' WHERE id = 1").run();
    await seedFlow({ directUrl: "https://direct.example/entry" });
    expect((await call("/api/admin/tracking-links", { campaignId: "1", flowId: "1" })).status).toBe(200);
    expect((await call("/api/admin/tracking-links", { campaignId: "1", flowId: "1", offerId: "missing" })).status).toBe(
      404,
    );
  });

  describe("readable Campaign entry /c/:campaignId", () => {
    it("reads live settings and configured Source mappings without consulting poisoned KV", async () => {
      await seedCampaignAndOffer();
      await DB.prepare("INSERT INTO sources(id,name,inbound_parameters) VALUES(7,'Live Source',?)")
        .bind(JSON.stringify({ keyword: ["live_kw"] }))
        .run();
      await DB.prepare("UPDATE campaigns SET default_source_id='7' WHERE id=1").run();
      await DB.prepare("INSERT INTO app_settings(key,value) VALUES('privacy',?)")
        .bind(JSON.stringify({ allowCollectingData: false }))
        .run();
      await KV.put(
        "source:7",
        JSON.stringify({ sourceId: "7", status: "active", inboundAliases: { keyword: ["old_kw"] } }),
      );
      KV.get = vi.fn().mockRejectedValue(new Error("Routing must never consult KV"));
      const first = await loadLiveClickConfig(DB, "1");
      expect(first?.sourceAliases).toEqual({ keyword: ["live_kw"] });
      expect(first?.runtimeSettings.privacy.allowCollectingData).toBe(false);
      expect(first?.runtimeSettings.privacySnapshotConfirmed).toBe(true);
      expect((await app.request("/c/1", {}, env())).status).toBe(302);
      // Only the live-config version key may be consulted; routing data never comes from KV.
      expect(vi.mocked(KV.get).mock.calls.map((call: unknown[]) => call[0])).toEqual([
        "livecfg:v2:latest:1",
        "livecfg:v1:version",
        "livecfg:v1:epoch:1",
        "livecfg:v1:offer-epoch:1",
      ]);
      await DB.prepare("UPDATE sources SET inbound_parameters=? WHERE id=7").bind('{"keyword":["next_kw"]}').run();
      expect((await loadLiveClickConfig(DB, "1"))?.sourceAliases).toEqual({ keyword: ["next_kw"] });
    });

    it.each(["target-query", "target-routing"])("returns 503 for transfer %s storage failures", async (failure) => {
      await seedCampaignAndOffer();
      await seedFlow({ actionType: "send_to_campaign" });
      await DB.prepare("UPDATE flows SET action_payload='2' WHERE id=1").run();
      await DB.prepare("INSERT INTO campaigns(id,name) VALUES(2,'Target')").run();
      const prepare = DB.prepare;
      const batch = DB.batch;
      let batches = 0;
      DB.prepare = (sql: string) => {
        if (failure === "target-query" && sql === "SELECT * FROM campaigns WHERE id = ? LIMIT 1")
          throw new Error("private target query failure");
        return prepare(sql);
      };
      DB.batch = (queries: unknown[]) => {
        if (++batches === 2 && failure === "target-routing") throw new Error("private routing failure");
        return batch(queries);
      };
      const response = await app.request("/c/1", {}, env());
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("private");
    });

    it("selects the current immutable Landing version without KV publication or click-time history writes", async () => {
      const fixture = await independentFixture();
      try {
        await fixture.DB.prepare("INSERT INTO flow_landing_pool(flow_id,landing_id) VALUES('2','3')").run();
        await fixture.DB.prepare("INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES('2','4')").run();
        expect((await loadLiveClickConfig(fixture.DB, "1"))?.flows[0].flowVersionId).toBe(
          fixture.version.flowVersionId,
        );
        const html = '<h1>Updated now</h1><a href="{offer}">Continue</a>';
        await fixture.DB.prepare("UPDATE landings SET html=? WHERE id=3").bind(html).run();
        const landing = (await saveLandingRuntimeVersion(fixture.DB, { landingId: "3", html }))!;
        const version = await saveFlowRuntimeVersion(fixture.DB, {
          v: 1,
          campaignId: fixture.version.campaignId,
          flowId: fixture.version.flowId,
          schemaRevision: fixture.version.schemaRevision,
          offerSelection: fixture.version.offerSelection,
          offerPool: fixture.version.offerPool,
          landingPool: [{ landingId: "3", landingVersionId: landing.contentHash, weight: 100, position: 0 }],
        });
        const count = await fixture.DB.prepare("SELECT COUNT(*) AS n FROM runtime_flow_versions").first();
        expect((await loadLiveClickConfig(fixture.DB, "1"))?.flows[0].flowVersionId).toBe(version.flowVersionId);
        expect(await fixture.DB.prepare("SELECT COUNT(*) AS n FROM runtime_flow_versions").first()).toEqual(count);
        await saveFlowRuntimeVersion(fixture.DB, {
          v: 1,
          campaignId: version.campaignId,
          flowId: version.flowId,
          schemaRevision: version.schemaRevision,
          offerSelection: version.offerSelection,
          landingPool: version.landingPool,
          offerPool: [{ offerId: "5", weight: 100, position: 0 }],
        });
        const batch = fixture.DB.batch;
        let returnedVersions = -1;
        vi.spyOn(fixture.DB, "batch").mockImplementation(async (queries) => {
          const result = await batch(queries);
          returnedVersions = result[5]?.results?.length ?? -1;
          return result;
        });
        expect((await loadLiveClickConfig(fixture.DB, "1"))?.flows[0].flowVersionId).toBe(version.flowVersionId);
        expect(returnedVersions).toBe(1);
      } finally {
        fixture.DB.close();
      }
    });

    it("uses the live canonical path for authenticated Click API and transfer targets", async () => {
      await seedCampaignAndOffer();
      await seedFlow({ actionType: "send_to_campaign" });
      await DB.prepare("UPDATE flows SET action_payload='2' WHERE id=1").run();
      await DB.prepare("INSERT INTO campaigns(id,name) VALUES(2,'Target')").run();
      await DB.prepare(
        "INSERT INTO flows(id,campaign_id,name,action_type,action_payload) VALUES(2,'2','Live Target','show_text','Live transfer')",
      ).run();
      await KV.put("flows:2", "[]");
      DB.withSession = vi.fn(() => ({ prepare: DB.prepare, batch: DB.batch }));
      const credential = (await mutateCampaignClickApiToken(DB, "1", "rotate"))!.token!;
      const response = await app.request(`/click_api/v3?token=${credential}`, {}, env());
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ status: "200", body: "Live transfer" });
      await DB.prepare("UPDATE flows SET action_payload='Immediately changed' WHERE id=2").run();
      expect(await (await app.request(`/click_api/v3?token=${credential}`, {}, env())).json()).toMatchObject({
        body: "Immediately changed",
      });
    });

    it.each([null, "", "   "])("keeps paired Offer fallback for active empty Landing HTML (%j)", async (html) => {
      await seedCampaignAndOffer();
      await DB.prepare("INSERT INTO landings(id,name,html) VALUES(1,'Empty',?)").bind(html).run();
      await seedFlow({ flowType: 1 });
      await DB.prepare("UPDATE flows SET landing_id='1' WHERE id=1").run();
      await KV.put("landing:1", "<p>Stale cached HTML</p>");
      const bindings = env();
      const response = await app.request("/c/1", {}, bindings);
      expect(response.status).toBe(302);
      const target = new URL(response.headers.get("location")!);
      expect(target.host).toBe("offer.example");
      const point = bindings.CLICK_AE.writeDataPoint.mock.calls[0][0];
      expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(point.blobs[0]);
      expect(point.blobs[1]).toBe("1"); // offerId
      expect(point.blobs[3]).toBe("1"); // landingId
    });

    it.each(["paused", "missing"])(
      "rejects %s live Landing instead of falling back to Offer or stale KV",
      async (state) => {
        await seedCampaignAndOffer();
        if (state === "paused")
          await DB.prepare(
            "INSERT INTO landings(id,name,html,state) VALUES(1,'Stopped','<p>Current HTML</p>','paused')",
          ).run();
        await seedFlow({ flowType: 1 });
        await DB.prepare("UPDATE flows SET landing_id='1' WHERE id=1").run();
        await KV.put("landing:1", "<p>Stale cached HTML</p>");
        const response = await app.request("/c/1", {}, env());
        expect(response.status).toBe(404);
        expect(response.headers.get("location")).toBeNull();
      },
    );

    it("ignores poisoned Offer URLs and rejects a paused live Landing with cached HTML", async () => {
      await seedCampaignAndOffer();
      await KV.put("offer:1", JSON.stringify({ offerId: "1", url: "https://poisoned.example" }));
      const first = await app.request("/c/1", {}, env());
      expect(first.status).toBe(302);
      expect(new URL(first.headers.get("location")!).host).toBe("offer.example");
      await DB.prepare(
        "INSERT INTO landings(id,name,html,state) VALUES(1,'Stopped','<p>Current HTML</p>','paused')",
      ).run();
      await seedFlow({ flowType: 1 });
      await DB.prepare("UPDATE flows SET landing_id='1' WHERE id=1").run();
      await KV.put("landing:1", "<p>Cached HTML must never be served</p>");
      expect((await app.request("/c/1", {}, env())).status).toBe(404);
    });
    it.each(["short", "signed"])("observes live targets and state with poisoned KV for %s entry", async (kind) => {
      await seedCampaignAndOffer();
      await seedFlow({ actionType: "show_text" });
      const issued = await call("/api/admin/tracking-links", {
        campaignId: "1",
        ...(kind === "signed" ? { flowId: "1" } : {}),
      });
      const { url } = (await issued.json()) as { url: string };
      await DB.prepare("UPDATE flows SET action_payload='Changed immediately' WHERE id=1").run();
      await KV.put("campaign:1", JSON.stringify({ campaignId: "1", state: "inactive" }));
      const response = await app.request(url, {}, env());
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("Changed immediately");
      await DB.prepare("UPDATE flows SET state='inactive' WHERE id=1").run();
      if (kind === "signed") expect((await app.request(url, {}, env())).status).toBe(404);
      await DB.prepare("UPDATE campaigns SET state='inactive' WHERE id=1").run();
      await KV.put("campaign:1", JSON.stringify({ campaignId: "1", state: "active" }));
      expect((await app.request(url, {}, env())).status).toBe(404);
    });
    it("reselects healthy Regular Flows from live filters and weights on the same unbound short URL despite stale KV", async () => {
      await seedCampaignAndOffer();
      await seedFlow();
      await DB.prepare("UPDATE campaigns SET bind_visitors=NULL,flow_rotation='weighted' WHERE id=1").run();
      await DB.prepare("INSERT INTO offers(id,name,url) VALUES(2,'Second','https://second.example/landing')").run();
      await DB.prepare("UPDATE flows SET offer_id='1',weight=100,filters=? WHERE id=1")
        .bind(JSON.stringify({ keyword: ["cache-probe"] }))
        .run();
      await DB.prepare(
        "INSERT INTO flows(id,campaign_id,name,state,is_default,offer_id,weight,filters) VALUES(2,'1','Second','active',0,'2',1,?)",
      )
        .bind(JSON.stringify({ keyword: ["never-match"] }))
        .run();
      // Freeze the initial Flow snapshot; it must not override the later live filter/weight switch.
      await publishCampaign();
      await KV.put("campaign:1", JSON.stringify({ campaignId: "1", state: "inactive" }));
      const kvGet = vi.spyOn(KV, "get");
      const bindings = env();
      const url = "https://tracker.test/c/1?keyword=cache-probe";
      const clickIds: string[] = [];
      for (const [index, expectedFlow, expectedOffer, expectedHost] of [
        [0, "1", "1", "offer.example"],
        [1, "2", "2", "second.example"],
      ] as const) {
        if (index === 1) {
          // Both remain healthy and positive-weight; exactly one matches the identical request in each phase.
          await DB.prepare("UPDATE flows SET weight=1,filters=? WHERE id=1")
            .bind(JSON.stringify({ keyword: ["never-match"] }))
            .run();
          await DB.prepare("UPDATE flows SET weight=100,filters=? WHERE id=2")
            .bind(JSON.stringify({ keyword: ["cache-probe"] }))
            .run();
        }
        // Same app, env, original URL and headers. No cookies, publication, restart, or cache-buster between visits.
        const response = await app.request(url, { headers: { "user-agent": "Mozilla/5.0" } }, bindings);
        expect(response.status).toBe(302);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const target = new URL(response.headers.get("location")!);
        expect(target.host).toBe(expectedHost);
        expect(bindings.CLICK_AE.writeDataPoint).toHaveBeenCalledTimes(index + 1);
        const point = bindings.CLICK_AE.writeDataPoint.mock.calls[index][0];
        expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(point.blobs[0]);
        expect(point.indexes).toEqual(["1"]);
        expect(point.blobs.slice(1, 4)).toEqual([expectedOffer, expectedFlow, ""]);
        clickIds.push(point.blobs[0]);
      }
      expect(clickIds[1]).not.toBe(clickIds[0]);
      expect(kvGet.mock.calls.map(([key]) => key)).toEqual([
        "livecfg:v2:latest:1",
        "livecfg:v1:version",
        "livecfg:v1:epoch:1",
        "livecfg:v1:offer-epoch:1",
        "livecfg:v1:offer-epoch:2",
      ]);
    });
    it("Default Flow ignores dormant filters, position and weight using live primary D1 (#328)", async () => {
      await seedCampaignAndOffer({ defaultOffer: false });
      await seedFlow({ flowType: 1 });
      await DB.prepare("UPDATE campaigns SET bind_visitors=NULL,flow_rotation='sequential' WHERE id=1").run();
      await DB.prepare("UPDATE flows SET offer_id='1',filters='{broken',position=10000,weight=0 WHERE id=1").run();
      await DB.prepare(
        "INSERT INTO flows(id,campaign_id,name,state,is_default,offer_id,filters,position,weight) VALUES(2,'1','Nonmatching Regular','active',0,'1',?,0,100)",
      )
        .bind(JSON.stringify({ keyword: ["never-match"] }))
        .run();
      const session = vi.fn(() => ({ prepare: DB.prepare, batch: DB.batch }));
      DB.withSession = session;
      const kvGet = vi.spyOn(KV, "get");
      const bindings = env();
      const response = await app.request("https://tracker.test/c/1?keyword=default-probe", {}, bindings);
      expect(response.status).toBe(302);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const target = new URL(response.headers.get("location")!);
      expect(target.host).toBe("offer.example");
      const point = bindings.CLICK_AE.writeDataPoint.mock.calls[0][0];
      expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(point.blobs[0]);
      expect(point.indexes).toEqual(["1"]);
      expect(point.blobs.slice(1, 3)).toEqual(["1", "1"]); // offerId / flowId
      expect(session).toHaveBeenCalledWith("first-unconstrained");
      expect(kvGet.mock.calls.map(([key]) => key)).toEqual([
        "livecfg:v2:latest:1",
        "livecfg:v1:version",
        "livecfg:v1:epoch:1",
        "livecfg:v1:offer-epoch:1",
      ]);
    });
    it.each(["schema_revision", "runtime_revision"])(
      "reads live D1 despite an outdated same-ID Flow snapshot (%s)",
      async (column) => {
        await seedCampaignAndOffer();
        await seedFlow({ actionType: "show_text" });
        await DB.prepare(`UPDATE flows SET ${column}='new-revision' WHERE id=1`).run();
        const management = await call("/api/admin/tracking-links", { campaignId: "1" });
        expect(management.status).toBe(200);
        expect((await app.request("/c/1", {}, env())).status).toBe(200);
      },
    );

    it("keeps primary Campaign blacklist enforcement when the Campaign KV is absent", async () => {
      await seedCampaignAndOffer();
      await DB.prepare("UPDATE campaigns SET blacklist=? WHERE id=1")
        .bind(JSON.stringify([{ type: "ip", value: "1.2.3.4" }]))
        .run();
      const response = await app.request("/c/1", { headers: { "cf-connecting-ip": "1.2.3.4" } }, env());
      expect(response.status).toBe(404);
    });

    it.each([null, "invalid-json", "[]"])(
      "routes from live D1 when KV is absent or poisoned (%s)",
      async (snapshot) => {
        await seedCampaignAndOffer();
        await seedFlow({ actionType: "show_text" });
        if (snapshot !== null) await KV.put("flows:1", snapshot);
        else await KV.delete("flows:1");
        const response = await app.request("/c/1", {}, env());
        expect(response.status).toBe(200);
        expect(await response.text()).toBe("Campaign action");
      },
    );
    it("reads Campaign state on the nearest D1 replica session for every request", async () => {
      await seedCampaignAndOffer();
      DB.withSession = vi.fn(() => ({ prepare: DB.prepare, batch: DB.batch }));
      expect((await app.request("/c/1", {}, env())).status).toBe(302);
      await DB.prepare("UPDATE campaigns SET state='inactive' WHERE id=1").run();
      expect((await app.request("/c/1", {}, env())).status).toBe(404);
      expect(DB.withSession).toHaveBeenCalledWith("first-unconstrained");
    });

    it.each(["paired", "independent"])("runs %s Flow delivery through the canonical pipeline", async (mode) => {
      const fixture = await independentFixture("before_click", true);
      try {
        if (mode === "paired")
          await fixture.DB.prepare("UPDATE flows SET landing_offer_mode='paired' WHERE id=2").run();
        if (mode === "paired")
          await fixture.DB.prepare("INSERT INTO flow_schema_rows(flow_id,offer_id,weight) VALUES('2','4',100)").run();
        else await fixture.DB.prepare("INSERT INTO flow_offer_pool(flow_id,offer_id) VALUES('2','4')").run();
        const revision = (await fixture.DB.prepare(
          "SELECT schema_revision,runtime_revision FROM flows WHERE id=2",
        ).first()) as { schema_revision: string; runtime_revision: string };
        const cache = new Map<string, string>([
          [
            "flows:1",
            JSON.stringify([
              {
                campaignId: "1",
                flowId: "2",
                schemaRevision: revision!.schema_revision,
                runtimeRevision: revision!.runtime_revision,
                state: "active",
                landingOfferMode: mode,
                flowVersionId: fixture.version.flowVersionId,
                isDefault: 0,
                weight: 100,
                position: 0,
                rows: [{ offerId: "4", landingId: "", weight: 100, position: 0 }],
              },
            ]),
          ],
        ]);
        fixture.env.DOMAIN_CONFIG_CACHE = {
          get: async (key: string) => cache.get(key) ?? null,
          // #379 read-side KV cache write-back: independent-runtime path calls put on a cold miss.
          put: async () => undefined,
        } as unknown as KVNamespace;
        fixture.env.UNIQUE_DO = {
          idFromName: () => "1",
          get: () => ({ isUnique: async () => ({ isUnique: true }) }),
        } as unknown as DurableObjectNamespace;
        const response = await app.request("https://tracker.example/c/1?offerId=5&flowId=999", {}, fixture.env);
        expect(response.status).toBe(302);
        const target = new URL(response.headers.get("location")!);
        expect(target.origin).toBe("https://offer.example");
        expect(fixture.writeClick).toHaveBeenCalledOnce();
        expect(fixture.writeClick.mock.calls[0][0].blobs[2]).toBe("2");
        expect(fixture.writeClick.mock.calls[0][0].blobs[1]).toBe("4");
      } finally {
        fixture.DB.close();
      }
    });

    it("uses the current default after a week, with fresh signed attribution on each click", async () => {
      await seedCampaignAndOffer();
      const issued = await call("/api/admin/tracking-links", { campaignId: "1" });
      const { url } = (await issued.json()) as { url: string };
      const firstEnv = env();
      const first = await app.request(url, {}, firstEnv);
      expect(first.status).toBe(302);
      const firstPoint = firstEnv.CLICK_AE.writeDataPoint.mock.calls[0][0];
      expect(decodeOutboundSubIdToUuid(new URL(first.headers.get("location")!).searchParams.get("subid")!)).toBe(
        firstPoint.blobs[0],
      );
      await DB.prepare("INSERT INTO offers(id,name,url) VALUES(2,'Updated','https://updated.example/path')").run();
      await DB.prepare("UPDATE campaigns SET default_offer_id='2' WHERE id=1").run();
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 8 * 86400000);
      const nextEnv = env();
      const next = await app.request(
        url + "?offerId=1&flowId=99&landingId=99&destination=https://evil.example",
        {},
        nextEnv,
      );
      expect(next.status).toBe(302);
      const target = new URL(next.headers.get("location")!);
      expect(target.origin).toBe("https://updated.example");
      const nextPoint = nextEnv.CLICK_AE.writeDataPoint.mock.calls[0][0];
      expect(decodeOutboundSubIdToUuid(target.searchParams.get("subid")!)).toBe(nextPoint.blobs[0]);
      expect(nextPoint.indexes).toEqual(["1"]);
      expect(nextPoint.blobs.slice(1, 4)).toEqual(["2", "", ""]); // offerId / flowId / landingId
      expect(nextPoint.blobs[0]).not.toBe(firstPoint.blobs[0]);
      expect(next.headers.get("cache-control")).toBe("no-store");
    });

    it.each(["missing", "inactive", "archived_at", "no-db", "db-error"])(
      "fails closed for %s Campaign storage/state",
      async (condition) => {
        await seedCampaignAndOffer();
        // An active cache cannot authorize a disabled or unavailable primary Campaign.
        await publishCampaign();
        if (condition === "inactive") await DB.prepare("UPDATE campaigns SET state=? WHERE id=1").bind(condition).run();
        if (condition === "archived_at")
          await DB.prepare("UPDATE campaigns SET archived_at='2026-11-13' WHERE id=1").run();
        const bindings = env();
        if (condition === "no-db") bindings.DB = null;
        if (condition === "db-error")
          bindings.DB = {
            prepare: () => {
              throw new Error("unavailable");
            },
          };
        const response = await app.request(condition === "missing" ? "/c/999" : "/c/1", {}, bindings);
        expect(response.status).toBe(condition === "db-error" ? 503 : 404);
        expect(bindings.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
      },
    );

    it.each(["0", "01", "-1", "1.0", "1e0", "9007199254740992"])(
      "does not treat noncanonical ID %s as a Campaign",
      async (id) => {
        await seedCampaignAndOffer();
        expect((await app.request(`/c/${id}`, {}, env())).status).toBe(422);
      },
    );
  });

  it.each([0, 100])("does not use unrunnable row Offers to permit signing (weight=%s)", async (weight) => {
    await seedCampaignAndOffer({ defaultOffer: false });
    await seedFlow();
    await DB.prepare("UPDATE offers SET status = 'paused' WHERE id = 1").run();
    await DB.prepare("INSERT INTO flow_schema_rows (flow_id, offer_id, weight) VALUES ('1', '1', ?)")
      .bind(weight)
      .run();
    expect((await call("/api/admin/tracking-links", { campaignId: "1" })).status).toBe(400);
  });
});
