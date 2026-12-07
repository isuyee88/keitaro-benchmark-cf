import { afterEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { UniqueShard } from "../durable/UniqueShard";
import { createCt3 } from "../lib/ct3";
import { toFlowConfig, type FlowConfig } from "../lib/flow-config";
import * as offerCapacity from "../lib/offer-capacity";
import { createTestD1 } from "../lib/testing/sqlite-d1";

const SECRET = "visitor-binding-test";
const ct3 = createCt3();

function fixture(campaignId = "camp-1") {
  const records = new Map<string, unknown>();
  let alarm: number | null = null;
  const storage = {
    getAlarm: async () => alarm,
    setAlarm: async (time: number) => {
      alarm = time;
    },
    get: async (key: string) => records.get(key),
    put: async (key: string, value: unknown) => {
      records.set(key, value);
    },
    delete: async (key: string) => records.delete(key),
    list: async ({
      prefix = "",
      startAfter = "",
      limit = 100,
    }: { prefix?: string; startAfter?: string; limit?: number } = {}) =>
      new Map(
        [...records]
          .filter(([key]) => key.startsWith(prefix) && key > startAfter)
          .sort(([a], [b]) => a.localeCompare(b))
          .slice(0, limit),
      ),
    transaction: async <T>(operation: (txn: DurableObjectTransaction) => Promise<T>): Promise<T> =>
      operation(storage as unknown as DurableObjectTransaction),
  };
  const shard = new UniqueShard({ storage, id: { name: campaignId } } as never, {} as never);
  const campaign: Record<string, unknown> = {
    campaignId,
    state: "active",
    bindVisitors: "s",
    flowRotation: "weighted",
    bindingGeneration: "2026-11-10T00:00:00.000Z",
  };
  let flows: FlowConfig[] = [flow("A", 100, { campaignId }), flow("B", 0, { campaignId })];
  const runtime: Record<string, unknown> = { version: 1 };
  const env = {
    ENVIRONMENT: "test",
    CLICK_TOKEN_SECRET: SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: "old-secret",
    CLICK_AE: { writeDataPoint: vi.fn() },
    DOMAIN_CONFIG_CACHE: {
      get: vi.fn(async (key: string) =>
        key === `campaign:${campaignId}`
          ? JSON.stringify(campaign)
          : key === `flows:${campaignId}`
            ? JSON.stringify(flows)
            : key.startsWith("settings:")
              ? JSON.stringify(runtime)
              : null,
      ),
    },
    UNIQUE_DO: { idFromName: vi.fn(() => ({})), get: vi.fn(() => shard) },
  };
  const hit = async (cookie = "", explicitFlow = "", url = "", offerId = "") => {
    const token = await ct3.sign(
      {
        clickId: "seed",
        campaignId,
        offerId,
        landingId: "",
        flowId: explicitFlow,
        variant: "v1",
        issuedAt: new Date().toISOString(),
      },
      SECRET,
    );
    return app.request(
      `https://track.example/c/${token}${url}`,
      { headers: { cookie, "user-agent": "Mozilla/5.0", "cf-connecting-ip": "1.2.3.4" } },
      env,
    );
  };
  return {
    campaign,
    runtime,
    shard,
    env,
    records,
    hit,
    setFlows: (value: FlowConfig[]) => {
      flows = value;
    },
  };
}

function flow(id: string, weight: number, extra: Partial<FlowConfig> = {}): FlowConfig {
  return {
    ...toFlowConfig({ id, campaign_id: "camp-1", state: "active", weight, position: 0 }),
    actionType: "show_text",
    actionPayload: id,
    ...extra,
  };
}

function visitorCookie(response: Response): string {
  return (
    response.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-cvb="))
      ?.split(";")[0] ?? ""
  );
}

function expectNoStore(response: Response) {
  const cacheControl = response.headers.get("cache-control") ?? "";
  expect(cacheControl).toMatch(/(?:^|,\s*)no-store(?:,|$)/);
  expect(cacheControl).not.toMatch(/public|max-age|s-maxage/);
}

function pairedFixture(policy: "s" | "sl" | "slo", sameLanding = false, extra: Partial<FlowConfig> = {}) {
  const f = fixture();
  f.campaign.bindVisitors = policy;
  f.setFlows([
    flow("A", 100, {
      actionType: null,
      rows: [
        { landingId: "L1", offerId: "O1", weight: 1, position: 0 },
        { landingId: sameLanding ? "L1" : "L2", offerId: "O2", weight: 1, position: 1 },
      ],
      ...extra,
    }),
  ]);
  const originalGet = f.env.DOMAIN_CONFIG_CACHE.get.getMockImplementation()!;
  f.env.DOMAIN_CONFIG_CACHE.get.mockImplementation(async (key: string) =>
    key === "offer:O1" || key === "offer:O2"
      ? JSON.stringify({ offerId: key.slice(6), url: `https://destination.example/${key.slice(6)}` })
      : key === "landing:L1" || key === "landing:L2"
        ? `<p>${key.slice(8)}</p>`
        : originalGet(key),
  );
  // These two root IDs select opposite equal-weight rows. The middle UUID is the browser identity.
  vi.spyOn(crypto, "randomUUID")
    .mockReturnValueOnce("00000000-0000-4000-8000-000000000001")
    .mockReturnValueOnce("00000000-0000-4000-8000-000000000003")
    .mockReturnValueOnce("00000000-0000-4000-8000-000000000002");
  return f;
}

// Historical broken references belong only in this per-test SQLite D1 fixture.
// Reuse fixture() for the real UniqueShard, cookie, attribution and request path.
async function livePairedFixture(policy: "sl" | "slo" | null) {
  const f = fixture("1");
  const db = await createTestD1();
  Object.assign(f.env, { DB: db });
  db.raw.exec(
    "INSERT INTO campaigns(id,name,state) VALUES(1,'Historical paired fixture','active');" +
      "INSERT INTO flows(id,campaign_id,name,state) VALUES(2,'1','Paired','active');" +
      "INSERT INTO landings(id,name,html) VALUES(3,'First','<p>L1</p>'),(4,'Second','<p>L2</p>');" +
      "INSERT INTO offers(id,name,url) VALUES" +
      "(5,'First','https://destination.example/first')," +
      "(6,'Second','https://destination.example/second')," +
      "(7,'Fallback','https://destination.example/fallback');" +
      "INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight,position)" +
      " VALUES(2,'3','5',1,0),(2,'4','6',1,1);",
  );
  await db.prepare("UPDATE campaigns SET bind_visitors=? WHERE id=1").bind(policy).run();
  return { ...f, db };
}

afterEach(() => vi.restoreAllMocks());

describe("#144 live paired eligibility", () => {
  it.each([
    { policy: null, table: "landings" },
    { policy: "slo" as const, table: "offers" },
  ])(
    "returns 503 before attribution or binding when $table eligibility storage fails ($policy)",
    async ({ policy, table }) => {
      const f = await livePairedFixture(policy);
      const prepare = f.db.prepare.bind(f.db);
      const failure = vi.fn(() => {
        throw new Error("test metadata storage failure");
      });
      const bundle = vi.spyOn(f.shard, "selectVisitorBundle");
      vi.spyOn(f.db, "prepare").mockImplementation((...args: unknown[]) => {
        const sql = String(args[0]);
        // Intercept only the candidate metadata eligibility query (either in LiveConfig batch or fallback loadEligiblePairedRows).
        if (
          sql.startsWith(`SELECT id FROM ${table} WHERE id IN (SELECT value FROM json_each(?))`) ||
          sql.startsWith(`SELECT id FROM ${table} WHERE `) ||
          (table === "offers" && sql.includes("FROM offers o"))
        )
          return failure();
        return prepare(sql);
      });
      try {
        const response = await app.request("/c/1", {}, f.env);
        expect(failure).toHaveBeenCalledOnce();
        expect(response.status).toBe(503);
        expectNoStore(response);
        expect(await response.json()).toMatchObject({ ok: false, status: 503 });
        expect(response.headers.get("location")).toBeNull();
        // Flow affinity may already establish browser identity; no successful target click is issued.
        const cookies = response.headers.getSetCookie();
        expect(cookies.some((cookie) => cookie.startsWith("ct="))).toBe(false);
        expect(cookies.every((cookie) => policy === "slo" && cookie.startsWith("__Host-cvb="))).toBe(true);
        expect(f.env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
        expect(bundle).not.toHaveBeenCalled();
        expect([...f.records.keys()].some((key) => key.startsWith("visitor_bundle:v1:"))).toBe(false);
      } finally {
        f.db.close();
      }
    },
  );

  it("keeps a healthy legacy signed Offer fallback even when it differs from the Campaign default", async () => {
    const f = await livePairedFixture(null);
    vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
    try {
      await f.db.prepare("UPDATE campaigns SET default_offer_id='7' WHERE id=1").run();
      await f.db.prepare("UPDATE flows SET offer_id=NULL WHERE id=2").run();
      await f.db.prepare("UPDATE flow_schema_rows SET offer_id=NULL WHERE flow_id='2'").run();
      // Both row and Flow Offer are absent: this signed entry must use Offer 5, not default Offer 7.
      const response = await f.hit("", "", "", "5");
      expect(response.status).toBe(200);
      expectNoStore(response);
      expect(await response.text()).toBe("<p>L1</p>");
      expect(f.env.CLICK_AE.writeDataPoint).toHaveBeenCalledOnce();
      expect(f.env.CLICK_AE.writeDataPoint.mock.calls[0][0].blobs.slice(1, 4)).toEqual(["5", "2", "3"]);
    } finally {
      f.db.close();
    }
  });

  it.each(["landing-paused", "landing-archived", "landing-missing", "offer-paused", "offer-archived", "offer-missing"])(
    "keeps the healthy original sibling instead of drawing a %s target",
    async (broken) => {
      const f = await livePairedFixture(null);
      // The existing equal-row contract maps this click ID to the second (broken) row.
      vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000002");
      try {
        if (broken === "landing-paused") await f.db.prepare("UPDATE landings SET state='paused' WHERE id=4").run();
        if (broken === "landing-archived")
          await f.db.prepare("UPDATE landings SET archived_at='2026-11-13' WHERE id=4").run();
        if (broken === "landing-missing")
          await f.db.prepare("UPDATE flow_schema_rows SET landing_id='999' WHERE position=1").run();
        if (broken === "offer-paused") await f.db.prepare("UPDATE offers SET status='paused' WHERE id=6").run();
        if (broken === "offer-archived")
          await f.db.prepare("UPDATE offers SET archived_at='2026-11-13' WHERE id=6").run();
        if (broken === "offer-missing")
          await f.db.prepare("UPDATE flow_schema_rows SET offer_id='999' WHERE position=1").run();
        const response = await app.request("/c/1", {}, f.env);
        expect(response.status).toBe(200);
        expectNoStore(response);
        expect(await response.text()).toBe("<p>L1</p>");
        expect(f.env.CLICK_AE.writeDataPoint).toHaveBeenCalledOnce();
        expect(f.env.CLICK_AE.writeDataPoint.mock.calls[0][0].blobs.slice(1, 4)).toEqual(["5", "2", "3"]);
        expect([...f.records.keys()].some((key) => key.startsWith("visitor_bundle:v1:"))).toBe(false);
      } finally {
        f.db.close();
      }
    },
  );

  it.each(["sl", "slo"] as const)(
    "%s replaces an old unavailable tuple with its healthy original sibling",
    async (policy) => {
      const f = await livePairedFixture(policy);
      vi.spyOn(crypto, "randomUUID")
        .mockReturnValueOnce("00000000-0000-4000-8000-000000000001")
        .mockReturnValueOnce("00000000-0000-4000-8000-000000000003")
        .mockReturnValue("00000000-0000-4000-8000-000000000002");
      const bundle = vi.spyOn(f.shard, "selectVisitorBundle");
      try {
        const first = await f.hit();
        expect(first.status).toBe(200);
        expectNoStore(first);
        expect(await first.text()).toBe("<p>L1</p>");
        const cookie = visitorCookie(first);
        expect(cookie).not.toBe("");
        expect([...f.records].find(([key]) => key.startsWith("visitor_bundle:v1:"))?.[1]).toMatchObject({
          landingId: "3",
          offerId: policy === "slo" ? "5" : "",
        });
        // Deliberately local persisted-history fixture, never a management API or remote target mutation.
        await f.db.prepare("UPDATE landings SET state='paused' WHERE id=3").run();
        f.env.CLICK_AE.writeDataPoint.mockClear();
        const repeat = await f.hit(cookie);
        expect(repeat.status).toBe(200);
        expectNoStore(repeat);
        expect(await repeat.text()).toBe("<p>L2</p>");
        expect(visitorCookie(repeat)).toBe(cookie);
        expect(f.env.CLICK_AE.writeDataPoint).toHaveBeenCalledOnce();
        expect(f.env.CLICK_AE.writeDataPoint.mock.calls[0][0].blobs.slice(1, 4)).toEqual(["6", "2", "4"]);
        expect(bundle).toHaveBeenCalledTimes(2);
        expect(bundle.mock.calls[1][0].pairedRows).toEqual([{ landingId: "4", offerId: "6", weight: 1 }]);
        expect(bundle.mock.calls[1][0].flowVersionId).not.toBe(bundle.mock.calls[0][0].flowVersionId);
        expect([...f.records].find(([key]) => key.startsWith("visitor_bundle:v1:"))?.[1]).toMatchObject({
          landingId: "4",
          offerId: policy === "slo" ? "6" : "",
        });
      } finally {
        f.db.close();
      }
    },
  );

  it.each(["campaign", "explicit", "forced", "default"])(
    "keeps %s all-unavailable tuples fail-closed instead of enabling healthy top-level or Campaign fallback",
    async (entry) => {
      const f = await livePairedFixture(null);
      try {
        await f.db.prepare("UPDATE campaigns SET default_offer_id='7' WHERE id=1").run();
        await f.db
          .prepare("UPDATE flows SET offer_id='7',is_default=? WHERE id=2")
          .bind(entry === "forced" ? 2 : entry === "default" ? 1 : 0)
          .run();
        if (entry !== "default")
          await f.db
            .prepare(
              "INSERT INTO flows(id,campaign_id,name,state,is_default,offer_id) VALUES(8,'1','Default','active',1,'7')",
            )
            .run();
        await f.db.prepare("UPDATE landings SET state='paused' WHERE id IN (3,4)").run();
        const response = entry === "explicit" ? await f.hit("", "2") : await app.request("/c/1", {}, f.env);
        expect(response.status).toBe(404);
        expectNoStore(response);
        expect(response.headers.get("location")).toBeNull();
        expect(response.headers.getSetCookie()).toEqual([]);
        expect(f.env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
        expect([...f.records.keys()].some((key) => key.startsWith("visitor_bundle:v1:"))).toBe(false);
      } finally {
        f.db.close();
      }
    },
  );
});

describe("#144 paired fallback composition", () => {
  it("uses the destination current default for paired transfer fallback without reusing source or signed Offers", async () => {
    const f = await livePairedFixture(null);
    try {
      f.db.raw.exec(
        "UPDATE campaigns SET default_offer_id='5' WHERE id=1;" +
          "INSERT INTO offers(id,name,url) VALUES(10,'Signed source','https://destination.example/signed-source');" +
          "DELETE FROM flow_schema_rows WHERE flow_id='2';" +
          "UPDATE flows SET action_type='send_to_campaign',action_payload='8' WHERE id=2;" +
          "INSERT INTO campaigns(id,name,state,default_offer_id) VALUES(8,'Destination','active','7');" +
          "INSERT INTO flows(id,campaign_id,name,state) VALUES(9,'8','Destination paired','active');" +
          "INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight,position)" +
          " VALUES(9,'3',NULL,1,0),(9,'4',NULL,1,1);",
      );
      const token = await ct3.sign(
        {
          clickId: "seed",
          campaignId: "1",
          offerId: "10",
          landingId: "",
          flowId: "",
          variant: "v1",
          issuedAt: new Date().toISOString(),
        },
        SECRET,
      );
      const url = `https://track.example/c/${token}`;
      const destinationClicks: string[] = [];
      for (const expectedOffer of ["7", "6"]) {
        if (expectedOffer === "6") await f.db.prepare("UPDATE campaigns SET default_offer_id='6' WHERE id=8").run();
        f.env.CLICK_AE.writeDataPoint.mockClear();
        // Exact same URL and running app, no cookie binding, KV publication, restart or cache-buster.
        const response = await app.request(url, { headers: { "user-agent": "Mozilla/5.0" } }, f.env);
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(html).toMatch(/^<p>L[12]<\/p>$/);
        expect(response.headers.get("cache-control")).toMatch(/(?:^|,\s*)no-store(?:,|$)/);
        const points = f.env.CLICK_AE.writeDataPoint.mock.calls.map(([point]) => point);
        const parent = points.filter((point) => point.indexes[0] === "1");
        const child = points.filter((point) => point.indexes[0] === "8");
        expect(parent).toHaveLength(1);
        expect(parent[0].blobs.slice(1, 4)).toEqual(["", "2", ""]);
        expect(child).toHaveLength(1);
        expect(child[0].blobs.slice(1, 4)).toEqual([expectedOffer, "9", html === "<p>L1</p>" ? "3" : "4"]);
        expect(child[0].blobs[0]).toBe(parent[0].blobs[0]);
        destinationClicks.push(child[0].blobs[0]);
        expect([...f.records.keys()].some((key) => key.startsWith("visitor_bundle:v1:"))).toBe(false);
      }
      expect(destinationClicks[1]).not.toBe(destinationClicks[0]);
    } finally {
      f.db.close();
    }
  });

  it("keeps an empty-URL original paired Offer eligible until real capacity alternative resolution and final delivery validation", async () => {
    const f = await livePairedFixture("slo");
    vi.spyOn(crypto, "randomUUID")
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000001")
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000003")
      .mockReturnValue("00000000-0000-4000-8000-000000000002");
    const bundle = vi.spyOn(f.shard, "selectVisitorBundle");
    try {
      // A zero lifetime cap is immediately exhausted: no clock mocking or extra postback fixture is needed.
      f.db.raw.exec(
        "UPDATE flow_schema_rows SET weight=0 WHERE flow_id='2' AND position=1;" +
          "UPDATE offers SET url='',conversion_cap_enabled=1,total_cap=0," +
          " conversion_timezone='UTC',alternative_offer_id='7' WHERE id=5;",
      );
      // Deliberately do not mock resolveCapacityOffer: canonical click must execute its real D1 path.
      const first = await f.hit();
      expect(first.status).toBe(200);
      expect(await first.text()).toBe("<p>L1</p>");
      expect(first.headers.get("cache-control")).toMatch(/(?:^|,\s*)no-store(?:,|$)/);
      expect(f.env.CLICK_AE.writeDataPoint).toHaveBeenCalledOnce();
      expect(f.env.CLICK_AE.writeDataPoint.mock.calls[0][0].blobs.slice(1, 4)).toEqual(["7", "2", "3"]);
      expect(bundle).toHaveBeenCalledOnce();
      expect(bundle.mock.calls[0][0].pairedRows).toEqual([{ landingId: "3", offerId: "5", weight: 1 }]);
      expect([...f.records].find(([key]) => key.startsWith("visitor_bundle:v1:"))?.[1]).toMatchObject({
        landingId: "3",
        offerId: "5",
      });
      const cookie = visitorCookie(first);
      expect(cookie).not.toBe("");
      // Without exhausted capacity the same original empty URL must still fail at final delivery validation.
      await f.db.prepare("UPDATE offers SET conversion_cap_enabled=0 WHERE id=5").run();
      f.env.CLICK_AE.writeDataPoint.mockClear();
      const repeat = await f.hit(cookie);
      expect(repeat.status).toBe(404);
      expect(repeat.headers.get("location")).toBeNull();
      expect(repeat.headers.get("cache-control")).toMatch(/(?:^|,\s*)no-store(?:,|$)/);
      expect(f.env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
      expect(bundle).toHaveBeenCalledTimes(2);
      expect(bundle.mock.calls[1][0].pairedRows).toEqual(bundle.mock.calls[0][0].pairedRows);
      expect(bundle.mock.calls[1][0].flowVersionId).toBe(bundle.mock.calls[0][0].flowVersionId);
      expect([...f.records].find(([key]) => key.startsWith("visitor_bundle:v1:"))?.[1]).toMatchObject({
        landingId: "3",
        offerId: "5",
      });
    } finally {
      f.db.close();
    }
  });
});

describe("#135 paired Landing/Offer browser affinity", () => {
  it.each(["explicit", "forced", "default", "random", "sequential"])(
    "%s selection can bind targets without creating a Regular Flow binding",
    async (selection) => {
      const f = pairedFixture("slo", false, {
        isDefault: selection === "forced" ? 2 : selection === "default" ? 1 : 0,
      });
      if (selection === "random" || selection === "sequential") f.campaign.flowRotation = selection;
      const regular = vi.spyOn(f.shard, "selectVisitorFlow");
      const targets = vi.spyOn(f.shard, "selectVisitorBundle");
      const explicit = selection === "explicit" ? "A" : "";
      const first = await f.hit("", explicit);
      expect(first.status).toBe(200);
      expect(await first.text()).toBe("<p>L1</p>");
      const cookie = visitorCookie(first);
      expect(cookie).not.toBe("");
      const repeat = await f.hit(cookie, explicit);
      expect(repeat.status).toBe(200);
      expect(await repeat.text()).toBe("<p>L1</p>");
      if (selection === "default") expect(regular.mock.calls.map(([input]) => input.newFlowId)).toEqual([null, null]);
      else expect(regular).not.toHaveBeenCalled();
      expect([...f.records.keys()].some((key) => key.startsWith("visitor_binding:v1:"))).toBe(false);
      expect(targets).toHaveBeenCalledTimes(2);
      expect(f.env.CLICK_AE.writeDataPoint.mock.calls[1][0].blobs.slice(1, 4)).toEqual(["O1", "A", "L1"]);
    },
  );

  it("retains the original paired Offer when capacity temporarily sends delivery to an alternative", async () => {
    const f = fixture("1");
    const db = await createTestD1();
    Object.assign(f.env, { DB: db });
    db.raw.exec(`
      INSERT INTO campaigns(id,name,state,bind_visitors) VALUES(1,'Campaign','active','slo');
      INSERT INTO flows(id,campaign_id,name,state) VALUES(2,'1','Paired','active');
      INSERT INTO landings(id,name,html) VALUES(3,'First','<p>L1</p>'),(4,'Second','<p>L2</p>');
      INSERT INTO offers(id,name,url) VALUES
        (5,'Original','https://destination.example/original'),
        (6,'Other','https://destination.example/other'),
        (7,'Alternative','https://destination.example/alternative');
      INSERT INTO flow_schema_rows(flow_id,landing_id,offer_id,weight,position)
        VALUES(2,'3','5',1,0),(2,'4','6',1,1);
    `);
    vi.spyOn(crypto, "randomUUID")
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000001")
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000003")
      .mockReturnValueOnce("00000000-0000-4000-8000-000000000002");
    const capacity: offerCapacity.OfferCapacity = {
      offerId: "5",
      enabled: false,
      exhausted: false,
      timezone: "UTC",
      day: { localDate: "2026-11-10", since: "", until: "", used: 0, limit: null, remaining: null },
      total: { used: 0, limit: null, remaining: null },
    };
    const bundle = vi.spyOn(f.shard, "selectVisitorBundle");
    const resolve = vi.spyOn(offerCapacity, "resolveCapacityOffer").mockResolvedValue({
      offerId: "7",
      url: "https://destination.example/alternative",
      redirectType: "302",
      capacity,
    });
    try {
      const first = await f.hit();
      expect(first.status).toBe(200);
      expect(f.env.CLICK_AE.writeDataPoint.mock.calls[0][0].blobs[1]).toBe("7");
      expect([...f.records].find(([key]) => key.startsWith("visitor_bundle:v1:"))?.[1]).toMatchObject({ offerId: "5" });
      expect(bundle.mock.calls[0][0].pairedRows).toEqual([
        { landingId: "3", offerId: "5", weight: 1 },
        { landingId: "4", offerId: "6", weight: 1 },
      ]);
      resolve.mockResolvedValue({
        offerId: "5",
        url: "https://destination.example/original",
        redirectType: "302",
        capacity,
      });
      const repeat = await f.hit(visitorCookie(first));
      expect(repeat.status).toBe(200);
      expect(resolve).toHaveBeenNthCalledWith(2, db, "5");
      expect(f.env.CLICK_AE.writeDataPoint.mock.calls[1][0].blobs[1]).toBe("5");
      expect(bundle).toHaveBeenCalledTimes(2);
      expect(bundle.mock.calls[1][0].pairedRows).toEqual(bundle.mock.calls[0][0].pairedRows);
      expect(bundle.mock.calls[1][0].flowVersionId).toBe(bundle.mock.calls[0][0].flowVersionId);
    } finally {
      db.close();
    }
  });

  it.each(["privacy", "cookies"])("does not persist paired targets when %s disables binding", async (disabled) => {
    const f = pairedFixture("slo");
    if (disabled === "privacy") f.runtime.privacy = { allowCollectingData: false };
    else f.runtime.main = { trackingCookies: false };
    const bundle = vi.spyOn(f.shard, "selectVisitorBundle");
    const response = await f.hit();
    expect(response.status).toBe(200);
    expect(visitorCookie(response)).toBe("");
    expect(bundle).not.toHaveBeenCalled();
    expect([...f.records].some(([key]) => key.startsWith("visitor_bundle:v1:"))).toBe(false);
  });

  it("fails closed without a target AE event when paired binding storage fails", async () => {
    const f = pairedFixture("slo");
    vi.spyOn(f.shard, "selectVisitorBundle").mockRejectedValue(new Error("storage unavailable"));
    const response = await f.hit();
    expect(response.status).toBe(404);
    expect(f.env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it.each(["s", "sl", "slo"] as const)(
    "%s preserves only its configured affinity without inventing a Landing/Offer pair",
    async (policy) => {
      const f = pairedFixture(policy);
      const first = await f.hit();
      expect(first.status).toBe(200);
      expect(await first.text()).toBe("<p>L1</p>");
      expect(f.env.CLICK_AE.writeDataPoint.mock.calls[0][0].blobs.slice(0, 4)).toEqual([
        "00000000-0000-4000-8000-000000000001",
        "O1",
        "A",
        "L1",
      ]);
      const cookie = visitorCookie(first);
      expect(cookie).not.toBe("");
      const repeat = await f.hit(cookie);
      expect(repeat.status).toBe(200);
      expect(visitorCookie(repeat)).toBe(cookie);
      const expectedLanding = policy === "s" ? "L2" : "L1";
      const expectedOffer = policy === "s" ? "O2" : "O1";
      expect(await repeat.text()).toBe(`<p>${expectedLanding}</p>`);
      expect(f.env.CLICK_AE.writeDataPoint.mock.calls[1][0].blobs.slice(0, 4)).toEqual([
        "00000000-0000-4000-8000-000000000002",
        expectedOffer,
        "A",
        expectedLanding,
      ]);
    },
  );

  it.each(["sl", "slo"] as const)("%s applies Offer affinity within the same paired Landing", async (policy) => {
    const f = pairedFixture(policy, true);
    const first = await f.hit();
    expect(first.status).toBe(200);
    expect(f.env.CLICK_AE.writeDataPoint.mock.calls[0][0].blobs.slice(1, 4)).toEqual(["O1", "A", "L1"]);
    const repeat = await f.hit(visitorCookie(first));
    expect(repeat.status).toBe(200);
    expect(await repeat.text()).toBe("<p>L1</p>");
    expect(f.env.CLICK_AE.writeDataPoint.mock.calls[1][0].blobs.slice(1, 4)).toEqual([
      policy === "slo" ? "O1" : "O2",
      "A",
      "L1",
    ]);
  });
});

describe("Limit clicks with visitor binding", () => {
  const capped = (id: string, weight: number) =>
    flow(id, weight, {
      campaignId: "camp-1",
      filters: JSON.stringify({
        version: 2,
        mode: "AND",
        rows: [{ type: "limit_clicks", values: ["1"], mode: "IS", valueMode: "OR", window: "per_hour" }],
      }),
    });

  it("moves a browser bound to a full-cap Flow to another Flow instead of looping", async () => {
    const f = fixture();
    (f.env as Record<string, unknown>).ANALYTICS_SQL = { query: vi.fn(async () => ({ data: [] })) };
    f.setFlows([capped("A", 100), flow("B", 0, { campaignId: "camp-1" })]);
    const first = await f.hit();
    expect(await first.text()).toBe("A");
    const cookie = visitorCookie(first);
    f.setFlows([capped("A", 100), flow("B", 100, { campaignId: "camp-1" })]);
    const reserve = vi.spyOn(f.shard, "reserveFlowClick");
    const repeat = await f.hit(cookie);
    expect(await repeat.text()).toBe("B");
    expect(reserve.mock.calls.length).toBeLessThanOrEqual(2);
    // A new browser also skips the full Flow.
    expect(await (await f.hit()).text()).toBe("B");
  });
});

describe("#135 real browser visitor Regular Flow binding", () => {
  it("keeps the same browser on its Regular Flow when new traffic moves to another flow", async () => {
    const f = fixture();
    const first = await f.hit();
    expect(await first.text()).toBe("A");
    const cookie = visitorCookie(first);
    expect(cookie).toMatch(/^__Host-cvb=v1\./);
    f.setFlows([flow("A", 0), flow("B", 100)]);
    const repeat = await f.hit(cookie);
    expect(await repeat.text()).toBe("A");
    expect(visitorCookie(repeat)).toBe(cookie);
    expect(await (await f.hit()).text()).toBe("B");
    const cookies = repeat.headers.getSetCookie();
    expect(cookies).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^ct=/),
        expect.stringMatching(/__Host-cvb=.*Secure; HttpOnly; SameSite=Lax/),
      ]),
    );
  });

  it("uses sliding seconds TTL independently of fixed-window uniqueness", async () => {
    const f = fixture();
    f.campaign.cookiesTtl = 10;
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const start = Date.now();
    const first = await f.hit();
    const cookie = visitorCookie(first);
    f.setFlows([flow("A", 0), flow("B", 100)]);
    clock.mockReturnValue(start + 9_000);
    expect(await (await f.hit(cookie)).text()).toBe("A");
    clock.mockReturnValue(start + 18_000);
    expect(await (await f.hit(cookie)).text()).toBe("A");
    clock.mockReturnValue(start + 28_001);
    expect(await (await f.hit(cookie)).text()).toBe("B");
  });

  it("checks Forced before binding and leaves the Regular binding intact", async () => {
    const f = fixture();
    const cookie = visitorCookie(await f.hit());
    f.setFlows([flow("A", 0), flow("B", 100), flow("forced", 100, { isDefault: 2 })]);
    const forced = await f.hit(cookie);
    expect(await forced.text()).toBe("forced");
    expect(visitorCookie(forced)).toBe("");
    f.setFlows([flow("A", 0), flow("B", 100)]);
    expect(await (await f.hit(cookie)).text()).toBe("A");
  });

  it("explicit Flow links neither create nor use visitor binding", async () => {
    const f = fixture();
    const explicit = await f.hit("", "B");
    expect(await explicit.text()).toBe("B");
    expect(visitorCookie(explicit)).toBe("");
    const cookie = visitorCookie(await f.hit());
    expect(await (await f.hit(cookie, "B")).text()).toBe("B");
    expect(await (await f.hit(cookie)).text()).toBe("A");
  });

  it.each(["direct", "offer", "landing", "do_nothing"])(
    "retains both cookies for the %s response path",
    async (path) => {
      const f = fixture();
      const target = flow(
        "A",
        100,
        path === "direct"
          ? { actionType: null, directUrl: "https://destination.example/path" }
          : path === "do_nothing"
            ? { actionType: "do_nothing" }
            : { actionType: null, offerId: "offer", landingId: path === "landing" ? "landing" : null },
      );
      f.setFlows([target]);
      const originalGet = f.env.DOMAIN_CONFIG_CACHE.get.getMockImplementation()!;
      f.env.DOMAIN_CONFIG_CACHE.get.mockImplementation(async (key: string) =>
        key === "offer:offer"
          ? JSON.stringify({ offerId: "offer", url: "https://destination.example/path", campaignId: "camp-1" })
          : key === "landing:landing"
            ? "<p>Landing</p>"
            : originalGet(key),
      );
      const response = await f.hit();
      expect(response.status).toBe(path === "landing" || path === "do_nothing" ? 200 : 302);
      expect(visitorCookie(response)).not.toBe("");
      expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith("ct="))).toBe(true);
    },
  );

  it("defaults to 24 hours and continues a valid browser binding after 30 minutes", async () => {
    const f = fixture();
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const first = await f.hit();
    expect([...f.records].find(([key]) => key.startsWith("visitor_binding:v1:"))?.[1]).toMatchObject({
      expiresAt: start + 86_400_000,
    });
    const cookie = visitorCookie(first);
    f.setFlows([flow("A", 0), flow("B", 100)]);
    clock.mockReturnValue(start + 60 * 60 * 1000);
    expect(await (await f.hit(cookie)).text()).toBe("A");
  });

  it("a short-TTL Campaign cannot shorten the shared browser identity or another Campaign binding", async () => {
    const long = fixture();
    const short = fixture("camp-short");
    short.campaign.cookiesTtl = 1;
    const start = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    const cookie = visitorCookie(await long.hit());
    const shortResponse = await short.hit(cookie);
    const header = shortResponse.headers.getSetCookie().find((value) => value.startsWith("__Host-cvb="))!;
    const maxAge = Number(/Max-Age=(\d+)/.exec(header)?.[1]);
    expect(maxAge).toBe(31_536_000);
    clock.mockReturnValue(start + 2_000);
    long.setFlows([flow("A", 0), flow("B", 100)]);
    expect(await (await long.hit(maxAge > 2 ? visitorCookie(shortResponse) : "")).text()).toBe("A");
  });

  it.each(["inactive", "archived", "wrong-campaign", "removed", "default"])(
    "does not reuse %s bound flows",
    async (invalid) => {
      const f = fixture();
      const cookie = visitorCookie(await f.hit());
      const invalidA = flow(
        "A",
        0,
        invalid === "wrong-campaign"
          ? { campaignId: "other" }
          : invalid === "default"
            ? { isDefault: 1 }
            : { state: invalid },
      );
      f.setFlows(invalid === "removed" ? [flow("B", 100)] : [invalidA, flow("B", 100)]);
      expect(await (await f.hit(cookie)).text()).toBe("B");
    },
  );

  it("resets binding on a Campaign generation change and preserves filter bypass for an existing binding", async () => {
    const f = fixture();
    const cookie = visitorCookie(await f.hit());
    f.setFlows([flow("A", 0, { filters: JSON.stringify({ keyword: ["never"] }) }), flow("B", 100)]);
    expect(await (await f.hit(cookie)).text()).toBe("A");
    f.campaign.bindingGeneration = "2026-11-10T00:00:01.000Z";
    expect(await (await f.hit(cookie)).text()).toBe("B");
  });

  it.each(["sl", "slo"])("retains the Regular Flow under %s policy", async (policy) => {
    const f = fixture();
    f.campaign.bindVisitors = policy;
    const binding = vi.spyOn(f.shard, "selectVisitorFlow");
    const cookie = visitorCookie(await f.hit());
    expect(cookie).not.toBe("");
    f.setFlows([flow("A", 0), flow("B", 100)]);
    const response = await f.hit(cookie);
    expect(await response.text()).toBe("A");
    expect(visitorCookie(response)).toBe(cookie);
    expect(binding).toHaveBeenCalledTimes(2);
    expect(binding.mock.calls[1][0]).toMatchObject({ eligibleFlowIds: ["A", "B"], newFlowId: "B" });
  });

  it.each(["privacy", "cookies", "random", "sequential", "old-snapshot"])(
    "does not bind under %s",
    async (disabled) => {
      const f = fixture();
      const cookie = visitorCookie(await f.hit());
      const binding = vi.spyOn(f.shard, "selectVisitorFlow");
      if (disabled === "privacy") f.runtime.privacy = { allowCollectingData: false };
      if (disabled === "cookies") f.runtime.main = { trackingCookies: false };
      if (disabled === "random" || disabled === "sequential") f.campaign.flowRotation = disabled;
      if (disabled === "old-snapshot") delete f.campaign.bindingGeneration;
      const response = await f.hit(cookie);
      expect(response.status).toBe(200);
      expect(visitorCookie(response)).toBe("");
      expect(binding).not.toHaveBeenCalled();
    },
  );

  it("rejects forged browser identity and keeps DO failure behavior", async () => {
    const f = fixture();
    const first = await f.hit();
    const cookie = visitorCookie(first);
    expect(cookie).not.toBe("");
    f.setFlows([flow("A", 0), flow("B", 100)]);
    expect(await (await f.hit(`${cookie.slice(0, -1)}!`)).text()).toBe("B");
    const spy = vi.spyOn(f.shard, "isUnique").mockRejectedValue(new Error("storage unavailable"));
    expect((await f.hit(cookie)).status).toBe(500);
    spy.mockRestore();
  });

  it("binding RPC failure returns an unavailable Flow without issuing identity cookies", async () => {
    const f = fixture();
    vi.spyOn(f.shard, "selectVisitorFlow").mockRejectedValue(new Error("binding storage unavailable"));
    const response = await f.hit();
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ ok: false, status: 404 });
    expect(visitorCookie(response)).toBe("");
    expect(f.env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
  });

  it("does not create a binding when no Regular Flow is eligible", async () => {
    const f = fixture();
    f.setFlows([flow("default", 100, { isDefault: 1 })]);
    const response = await f.hit();
    expect(await response.text()).toBe("default");
    expect(visitorCookie(response)).toBe("");
    expect([...f.records.keys()].some((key) => key.startsWith("visitor_binding:v1:"))).toBe(false);
  });

  it("excludes wrong-Campaign candidates from new weighted binding", async () => {
    const f = fixture();
    f.setFlows([flow("outside", 1000, { campaignId: "other" }), flow("B", 100)]);
    expect(await (await f.hit()).text()).toBe("B");
  });

  it.each(["independent", "unknown", null])(
    "rejects a new weighted %j Flow before visitor binding or cookies",
    async (landingOfferMode) => {
      const f = fixture();
      f.setFlows([flow("A", 100, { landingOfferMode }), flow("B", 0)]);
      const binding = vi.spyOn(f.shard, "selectVisitorFlow");
      const uniqueness = vi.spyOn(f.shard, "isUnique");
      const response = await f.hit();
      expect(response.status).toBe(404);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(binding).not.toHaveBeenCalled();
      expect(uniqueness).toHaveBeenCalledOnce();
      expect(f.env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
      expect([...f.records.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toEqual([]);
    },
  );

  it.each(["independent", "unknown", null])(
    "invalidates an existing %j browser binding and reselects only a runnable paired Flow",
    async (landingOfferMode) => {
      const f = fixture();
      const cookie = visitorCookie(await f.hit());
      f.env.CLICK_AE.writeDataPoint.mockClear();
      f.setFlows([flow("A", 0, { landingOfferMode }), flow("B", 100)]);
      const response = await f.hit(cookie);
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("B");
      expect(visitorCookie(response)).toBe(cookie);
      expect(f.env.CLICK_AE.writeDataPoint).toHaveBeenCalledOnce();
      const bindings = [...f.records.entries()].filter(([key]) => key.startsWith("visitor_binding:v1:"));
      expect(bindings).toHaveLength(1);
      expect(bindings[0][1]).toMatchObject({ flowId: "B" });
    },
  );

  it("removes an unavailable existing binding when no runnable replacement can be chosen", async () => {
    const f = fixture();
    const cookie = visitorCookie(await f.hit());
    f.env.CLICK_AE.writeDataPoint.mockClear();
    f.setFlows([flow("A", 0, { landingOfferMode: "independent" })]);
    const response = await f.hit(cookie);
    expect(response.status).toBe(404);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(f.env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
    expect([...f.records.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toEqual([]);
  });

  it("keeps ordinary paired binding alongside an inactive independent draft", async () => {
    const f = fixture();
    f.setFlows([flow("A", 100), flow("draft", 100, { landingOfferMode: "independent", state: "inactive" })]);
    const response = await f.hit();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("A");
    expect(visitorCookie(response)).not.toBe("");
    expect([...f.records.entries()].find(([key]) => key.startsWith("visitor_binding:v1:"))?.[1]).toMatchObject({
      flowId: "A",
    });
  });

  it("allows a runnable paired selection alongside an active unavailable weight-zero Flow", async () => {
    const f = fixture();
    f.setFlows([flow("A", 100), flow("unused", 0, { landingOfferMode: "independent" })]);
    const response = await f.hit();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("A");
    expect(visitorCookie(response)).not.toBe("");
    expect([...f.records.entries()].find(([key]) => key.startsWith("visitor_binding:v1:"))?.[1]).toMatchObject({
      flowId: "A",
    });
  });

  it.each([{ isDefault: 2 as const }, { isDefault: 1 as const }])(
    "rejects an unavailable Forced/Default Flow with type $isDefault without binding or cookies",
    async ({ isDefault }) => {
      const f = fixture();
      f.setFlows([flow("unavailable", 100, { landingOfferMode: "independent", isDefault })]);
      const response = await f.hit();
      expect(response.status).toBe(404);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(f.env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
      expect([...f.records.keys()].filter((key) => key.startsWith("visitor_binding:v1:"))).toEqual([]);
    },
  );

  it("keeps Forced priority ahead of an unavailable weighted Regular candidate", async () => {
    const f = fixture();
    f.setFlows([flow("unavailable", 100, { landingOfferMode: "independent" }), flow("forced", 100, { isDefault: 2 })]);
    const binding = vi.spyOn(f.shard, "selectVisitorFlow");
    const response = await f.hit();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("forced");
    expect(visitorCookie(response)).toBe("");
    expect(binding).not.toHaveBeenCalled();
  });

  it("rejects a missing explicit Flow before uniqueness or existing visitor binding", async () => {
    const f = fixture();
    const cookie = visitorCookie(await f.hit());
    f.env.CLICK_AE.writeDataPoint.mockClear();
    const binding = vi.spyOn(f.shard, "selectVisitorFlow");
    const uniqueness = vi.spyOn(f.shard, "isUnique");
    const response = await f.hit(cookie, "removed");
    expect(response.status).toBe(404);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(binding).not.toHaveBeenCalled();
    expect(uniqueness).not.toHaveBeenCalled();
    expect(f.env.CLICK_AE.writeDataPoint).not.toHaveBeenCalled();
  });
});
