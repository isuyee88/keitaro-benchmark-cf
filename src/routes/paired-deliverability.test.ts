import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app } from "../app";
import { UniqueShard } from "../durable/UniqueShard";
import type { Env } from "../types";
import { mutateCampaignClickApiToken } from "../lib/click-api-token";
import { createCt3 } from "../lib/ct3";
import { readOfferCapacity } from "../lib/offer-capacity";
import { adminRequest } from "../lib/testing/admin-request";
import { createTestD1 } from "../lib/testing/sqlite-d1";
import { executeClick } from "./click";

const CLICK_SECRET = "paired-deliverability-local-test-only";
const HEADERS = { "user-agent": "Mozilla/5.0", "cf-connecting-ip": "127.0.0.1" };

describe("#317 paired delivery URL readiness and failed navigation attribution", () => {
  let DB: Awaited<ReturnType<typeof createTestD1>>;
  let bindings: Record<string, unknown>;
  const writeDataPoint = vi.fn();

  beforeEach(async () => {
    DB = await createTestD1();
    const store = new Map<string, string>();
    const KV = {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
      delete: async (key: string) => {
        store.delete(key);
      },
    };
    // Local storage with the real UniqueShard; no remote Durable Object or network call.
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
      list: async ({ prefix = "", startAfter = "", limit = 100 } = {}) =>
        new Map(
          [...records]
            .filter(([key]) => key.startsWith(prefix) && key > startAfter)
            .sort(([a], [b]) => a.localeCompare(b))
            .slice(0, limit),
        ),
      transaction: async <T>(operation: (txn: DurableObjectTransaction) => Promise<T>): Promise<T> =>
        operation(storage as unknown as DurableObjectTransaction),
    };
    const shard = new UniqueShard({ storage, id: { name: "1" } } as never, {} as never);
    writeDataPoint.mockClear();
    bindings = {
      ENVIRONMENT: "test",
      DB,
      CLICK_TOKEN_SECRET: CLICK_SECRET,
      CLICK_TOKEN_SECRET_PREVIOUS: "",
      DOMAIN_CONFIG_CACHE: KV,
      LANDING_PAGE_CACHE: KV,
      CLICK_AE: { writeDataPoint },
      UNIQUE_DO: { idFromName: () => "local-campaign", get: () => shard },
    };
  });
  afterEach(() => {
    vi.restoreAllMocks();
    DB.close();
  });

  const save = (path: string, body: unknown, method = "POST") =>
    adminRequest(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      bindings,
    );
  const hit = (path = "/c/1") => app.request(path, { headers: HEADERS }, bindings as unknown as Env);

  function historicalTargets({
    flowState = "active",
    campaignState = "active",
    withFlow = true,
    url = "http://",
    policy = null,
  }: {
    flowState?: "active" | "inactive";
    campaignState?: "active" | "inactive";
    withFlow?: boolean;
    url?: string;
    policy?: "slo" | null;
  } = {}) {
    // Deliberate per-test persisted history, never a remote or management bypass.
    DB.raw.prepare("INSERT INTO offers(id,name,url) VALUES(1,'Historical Offer',?)").run(url);
    DB.raw
      .prepare(
        "INSERT INTO campaigns(id,name,state,default_offer_id,bind_visitors) VALUES(1,'Historical Campaign',?,'1',?)",
      )
      .run(campaignState, policy);
    if (withFlow)
      DB.raw
        .prepare(
          "INSERT INTO flows(id,campaign_id,name,state,landing_offer_mode,offer_id) VALUES(1,'1','Historical paired',?,'paired','1')",
        )
        .run(flowState);
  }

  function expectFailedDelivery(response: Response, policy: "slo" | null = null) {
    expect(response.status).toBe(404);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(writeDataPoint).not.toHaveBeenCalled();
    const cookies = response.headers.getSetCookie();
    expect(cookies.some((value) => /^ct=/i.test(value.trimStart()))).toBe(false);
    if (policy === null) expect(cookies).toEqual([]);
    else expect(cookies.every((value) => value.startsWith("__Host-cvb="))).toBe(true);
  }

  it("rejects malformed Offer creation before persistence", async () => {
    const response = await save("/api/admin/offers", { name: "Malformed", url: "http://" });
    expect(response.status).toBe(400);
    expect(DB.raw.prepare("SELECT * FROM offers").all()).toEqual([]);
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("rejects malformed Offer PUT without changing the complete stored or API object", async () => {
    expect((await save("/api/admin/offers", { name: "Valid", url: "https://offer.example/original" })).status).toBe(
      201,
    );
    const beforeStored = DB.raw.prepare("SELECT * FROM offers WHERE id=1").get();
    const beforeRead = await adminRequest("/api/admin/offers/1", {}, bindings);
    expect(beforeRead.status).toBe(200);
    const beforeObject = await beforeRead.json();
    const response = await save("/api/admin/offers/1", { name: "Must not persist", url: "http://" }, "PUT");
    expect(response.status).toBe(400);
    expect(DB.raw.prepare("SELECT * FROM offers WHERE id=1").get()).toEqual(beforeStored);
    const afterRead = await adminRequest("/api/admin/offers/1", {}, bindings);
    expect(afterRead.status).toBe(200);
    expect(await afterRead.json()).toEqual(beforeObject);
  });

  it.each([
    "http://offer.example/{subid}?click={click_id}",
    "https://offer.example/{click_id}?subid={subid}&source={source}",
  ])("preserves the original valid HTTP(S) macro URL text: %s", async (url) => {
    const response = await save("/api/admin/offers", { name: "Macro compatible", url });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ row: { url } });
    expect(DB.raw.prepare("SELECT url FROM offers WHERE id=1").get()).toEqual({ url });
  });

  it("permits repair labels on historical malformed active routing but still refuses link readiness", async () => {
    historicalTargets();
    expect((await save("/api/admin/flows/1", { name: "Repair Flow label" }, "PUT")).status).toBe(200);
    expect(
      (
        await save(
          "/api/admin/campaigns/1",
          {
            name: "Repair Campaign label",
            state: "active",
            default_offer_id: "1",
          },
          "PUT",
        )
      ).status,
    ).toBe(200);
    expect(DB.raw.prepare("SELECT url FROM offers WHERE id=1").get()).toEqual({ url: "http://" });
    expect(DB.raw.prepare("SELECT name,state,offer_id FROM flows WHERE id=1").get()).toEqual({
      name: "Repair Flow label",
      state: "active",
      offer_id: "1",
    });
    expect((await save("/api/admin/tracking-links", { campaignId: "1" })).status).toBe(409);
  });

  it.each(["301", "302"])("records a healthy HTTP %s delivery as successful", async (redirectType) => {
    historicalTargets({ url: "https://offer.example/healthy" });
    DB.raw.prepare("UPDATE offers SET redirect_type=? WHERE id=1").run(redirectType);
    const response = await hit();
    expect(response.status).toBe(Number(redirectType));
    expect(response.headers.get("location")).toMatch(/^https:\/\/offer\.example\/healthy\?subid=/);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(writeDataPoint).toHaveBeenCalledOnce();
    expect(response.headers.getSetCookie().some((value) => value.startsWith("ct="))).toBe(true);
  });

  it("retains management boundary trimming without accepting embedded controls", async () => {
    const response = await save("/api/admin/offers", {
      name: "Trimmed",
      url: " \thttps://offer.example/template/{subid} \r\n",
    });
    expect(response.status).toBe(201);
    expect(DB.raw.prepare("SELECT url FROM offers WHERE id=1").get()).toEqual({
      url: "https://offer.example/template/{subid}",
    });
    const invalid = await save("/api/admin/offers", { name: "Embedded control", url: "https://off\ter.example/path" });
    expect(invalid.status).toBe(400);
    expect(DB.raw.prepare("SELECT COUNT(*) AS n FROM offers").get()).toEqual({ n: 1 });
  });

  it("guards the default-only Campaign activation against a different valid URL after readiness", async () => {
    historicalTargets({ withFlow: false, campaignState: "inactive", url: "https://offer.example/checked" });
    const before = DB.raw.prepare("SELECT * FROM campaigns WHERE id=1").get();
    const prepare = DB.prepare.bind(DB);
    let injected = 0;
    DB.prepare = (sql: string) => {
      if (/^UPDATE campaigns\b/.test(sql)) {
        expect(injected).toBe(0);
        injected++;
        DB.raw.exec("UPDATE offers SET url='https://offer.example/not-confirmed' WHERE id=1");
      }
      return prepare(sql);
    };
    const response = await save(
      "/api/admin/campaigns/1",
      {
        name: "Historical Campaign",
        state: "active",
        default_offer_id: "1",
      },
      "PUT",
    );
    expect(injected).toBe(1);
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT * FROM campaigns WHERE id=1").get()).toEqual(before);
  });

  it("refuses historical malformed paired activation and tracking-link readiness", async () => {
    historicalTargets({ flowState: "inactive" });
    const response = await save("/api/admin/flows/1", { state: "active" }, "PUT");
    expect(response.status).toBe(400);
    expect(DB.raw.prepare("SELECT state FROM flows WHERE id=1").get()).toEqual({ state: "inactive" });
    // Expose old persisted state to diagnostics without admitting it through the new guard.
    DB.raw.exec("UPDATE flows SET state='active' WHERE id=1");
    const link = await save("/api/admin/tracking-links", { campaignId: "1" });
    expect(link.status).toBe(409);
    expect((await link.json()) as Record<string, unknown>).not.toHaveProperty("url");
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("refuses a malformed default Offer with no Flow at Campaign activation and link readiness", async () => {
    historicalTargets({ withFlow: false, campaignState: "inactive" });
    const response = await save(
      "/api/admin/campaigns/1",
      {
        name: "Historical Campaign",
        state: "active",
        default_offer_id: "1",
      },
      "PUT",
    );
    expect(response.status).toBe(400);
    expect(DB.raw.prepare("SELECT state FROM campaigns WHERE id=1").get()).toEqual({ state: "inactive" });
    DB.raw.exec("UPDATE campaigns SET state='active' WHERE id=1");
    const link = await save("/api/admin/tracking-links", { campaignId: "1" });
    expect(link.status).toBe(409);
    expect((await link.json()) as Record<string, unknown>).not.toHaveProperty("url");
  });

  it("still rejects the original malformed URL in management when capacity is full and its alternative is healthy", async () => {
    historicalTargets({ flowState: "inactive", campaignState: "inactive" });
    DB.raw.exec(
      "INSERT INTO offers(id,name,url) VALUES(2,'Healthy alternative','https://offer.example/alternative');" +
        "UPDATE offers SET conversion_cap_enabled=1,total_cap=0,conversion_timezone='UTC',alternative_offer_id='2' WHERE id=1;",
    );
    // Zero lifetime capacity is already full, without postback fixtures or clock dependence.
    expect(await readOfferCapacity(DB, "1")).toMatchObject({ enabled: true, exhausted: true, total: { limit: 0 } });
    expect(DB.raw.prepare("SELECT status,url,archived_at FROM offers WHERE id=2").get()).toEqual({
      status: "active",
      url: "https://offer.example/alternative",
      archived_at: null,
    });
    expect((await save("/api/admin/flows/1", { state: "active" }, "PUT")).status).toBe(400);
    expect(DB.raw.prepare("SELECT state FROM flows WHERE id=1").get()).toEqual({ state: "inactive" });
    expect(
      (
        await save(
          "/api/admin/campaigns/1",
          {
            name: "Historical Campaign",
            state: "active",
            default_offer_id: "1",
          },
          "PUT",
        )
      ).status,
    ).toBe(400);
    expect(DB.raw.prepare("SELECT state FROM campaigns WHERE id=1").get()).toEqual({ state: "inactive" });
    // Expose legacy active history for diagnostics; runtime capacity compatibility is a separate #144 case.
    DB.raw.exec("UPDATE campaigns SET state='active' WHERE id=1; UPDATE flows SET state='active' WHERE id=1");
    const link = await save("/api/admin/tracking-links", { campaignId: "1" });
    expect(link.status).toBe(409);
    expect((await link.json()) as Record<string, unknown>).not.toHaveProperty("url");
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("rejects a URL-only change between paired readiness and the actual atomic Flow write", async () => {
    historicalTargets({ url: "https://offer.example/validated", flowState: "inactive" });
    const before = DB.raw.prepare("SELECT * FROM flows WHERE id=1").get();
    const batch = DB.batch.bind(DB);
    let injected = 0;
    let parentChanges: number | undefined;
    DB.batch = async (statements: D1PreparedStatement[]) => {
      const index = statements.findIndex((statement) =>
        /^\s*UPDATE flows\b/.test((statement as unknown as { sql: string }).sql),
      );
      if (index >= 0) {
        expect(injected).toBe(0);
        injected++;
        // Only this parent-write boundary: validation reads and publication batches are untouched.
        DB.raw.exec("UPDATE offers SET url='http://' WHERE id=1");
      }
      const results = await batch(statements);
      if (index >= 0) parentChanges = Number(results[index]?.meta?.changes);
      return results;
    };
    const response = await save(
      "/api/admin/flows/1",
      {
        state: "active",
        rows: [{ offer_id: "1", weight: 100, position: 0 }],
      },
      "PUT",
    );
    expect(injected).toBe(1); // A missed injection is a failure, never race proof.
    expect(parentChanges).toBe(0);
    expect(response.status).toBe(409);
    expect(DB.raw.prepare("SELECT * FROM flows WHERE id=1").get()).toEqual(before);
    expect(DB.raw.prepare("SELECT * FROM flow_schema_rows WHERE flow_id=1").all()).toEqual([]);
    expect(DB.raw.prepare("SELECT url FROM offers WHERE id=1").get()).toEqual({ url: "http://" });
  });

  it.each([
    { label: "no Landing", html: undefined },
    { label: "active Landing with null HTML", html: null },
    { label: "active Landing with empty HTML", html: "" },
  ])("does not attribute failed direct delivery for $label", async ({ html }) => {
    historicalTargets();
    if (html !== undefined) {
      DB.raw.prepare("INSERT INTO landings(id,name,html) VALUES(1,'Active empty',?)").run(html);
      DB.raw.exec("UPDATE flows SET landing_id='1' WHERE id=1");
    }
    expectFailedDelivery(await hit());
  });

  it("allows only browser affinity cookie, never ct or terminal AE, on a failed slo delivery", async () => {
    historicalTargets({ policy: "slo" });
    expectFailedDelivery(await hit(), "slo");
  });

  it("returns the real Click API failure envelope without success info, ct, redirect headers or AE", async () => {
    historicalTargets();
    DB.withSession = vi.fn(() => ({ prepare: DB.prepare, batch: DB.batch }));
    const token = (await mutateCampaignClickApiToken(DB, "1", "rotate"))!.token!;
    const response = await hit(`/click_api/v3?token=${encodeURIComponent(token)}&info=1`);
    expect(response.status).toBe(200); // API transport status differs from the terminal delivery status.
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
    const body = (await response.json()) as { status: string; headers: string[]; info?: unknown; token?: unknown };
    expect(body.status).toBe("404");
    expect(body).not.toHaveProperty("info");
    expect(body).not.toHaveProperty("token");
    expect(body.headers.some((header) => /^(?:location:|set-cookie:\s*ct=)/i.test(header))).toBe(false);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it("keeps legacy signed delivery failures out of onDecision as well as terminal AE and ct", async () => {
    historicalTargets();
    const ct3 = createCt3();
    const token = await ct3.sign(
      {
        campaignId: "1",
        flowId: "1",
        offerId: "1",
        landingId: "",
        clickId: "entry-only",
        variant: "",
        issuedAt: new Date().toISOString(),
      },
      CLICK_SECRET,
    );
    // Actual app entry proves signed routing is wired to the same failure boundary.
    expectFailedDelivery(await hit(`/c/${token}`));
    const onDecision = vi.fn();
    const observedEntry = new Hono<{ Bindings: Env }>();
    observedEntry.get("/c/:token", async (c) => {
      const payload = await ct3.verify(
        c.req.param("token"),
        c.env.CLICK_TOKEN_SECRET,
        c.env.CLICK_TOKEN_SECRET_PREVIOUS,
      );
      if (!payload) return c.json({ ok: false, status: 422 }, 422);
      // Test adapter observes the callback after real verification; never mocks executeClick.
      return executeClick(c, payload, { onDecision });
    });
    expectFailedDelivery(await observedEntry.request(`/c/${token}`, { headers: HEADERS }, bindings as unknown as Env));
    expect(onDecision).not.toHaveBeenCalled();
  });
});
