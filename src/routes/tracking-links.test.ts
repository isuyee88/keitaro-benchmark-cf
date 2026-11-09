import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from "vitest";

import { app } from "../app";
import { signJwt } from "../lib/jwt";
import { createCt3 } from "../lib/ct3";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { syncCampaignFlows } from "../lib/flow-config";
import { syncCampaignConfig } from "../lib/campaign-config";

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
  DB = await createTestD1();
  const store = new Map<string, string>();
  KV = {
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string) => {
      store.set(key, value);
    },
  };
});
afterEach(() => DB?.close());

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
}

async function publishCampaign() {
  const campaign = await DB.prepare("SELECT * FROM campaigns WHERE id = 1").first();
  await syncCampaignConfig(KV, { ...campaign, id: String(campaign.id) });
  await syncCampaignFlows(KV, DB, "1");
}

describe("POST /api/admin/tracking-links", () => {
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
    const payload = await createCt3().verify(body.token, CLICK_SECRET, "");
    expect(payload).toMatchObject({ campaignId: "1", offerId: "", flowId: bindFlow ? "1" : "" });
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
        const body = (await issued.json()) as { token: string; url: string };
        expect(await createCt3().verify(body.token, CLICK_SECRET, "")).toMatchObject({ offerId: "", flowId });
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
