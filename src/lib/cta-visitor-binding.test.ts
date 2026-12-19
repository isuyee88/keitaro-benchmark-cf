import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../types";
import type { CtaTokenPayload } from "./cta-token";
import { createTestD1 } from "./testing/sqlite-d1";
import { visitorIdentity, VISITOR_COOKIE_NAME } from "./visitor-binding";
import type { IndependentTargetBinding, IndependentTargetChoice } from "./independent-runtime";

const helperPath = "./cta-visitor-binding";
const helper = async () => (await import(helperPath)).ctaVisitorBinding;
const SECRET = "cta-visitor-binding-current-test-secret";
const PREVIOUS = "cta-visitor-binding-previous-test-secret";
const capability: CtaTokenPayload = {
  v: 1,
  purpose: "landing-cta",
  aud: "https://tracker.example",
  campaignId: "1",
  flowId: "11",
  schemaRevision: "revision-1",
  flowVersionId: "b".repeat(64),
  landingId: "L1",
  landingVersionId: "c".repeat(64),
  rootClickId: "root-1",
  nonce: "00000000-0000-4000-8000-000000000001",
  stage: "after_click",
  sourceId: "original-source",
  macros: {},
  privacy: true,
  collectClicks: true,
  issuedAt: 1,
  expiresAt: 3601,
};
const choice: IndependentTargetChoice = {
  flowVersionId: capability.flowVersionId,
  stage: "cta",
  selectionStage: "after",
  eligibleLandingIds: ["L1"],
  eligibleOfferIds: ["O1", "O2"],
  proposedLandingId: "L1",
  proposedOfferId: "O1",
};
type Database = Awaited<ReturnType<typeof createTestD1>>;
let db: Database | undefined;
afterEach(() => {
  db?.close();
  db = undefined;
  vi.restoreAllMocks();
});
async function fixture() {
  db = await createTestD1();
  db.exec(
    `INSERT INTO campaigns(id,name,bind_visitors,cookies_ttl) VALUES(1,'Current','slo',3600),(2,'Other','sl',7200)`,
  );
  const prepare = vi.fn(db.prepare.bind(db));
  db.withSession = vi.fn(() => ({ prepare }));
  const browser = await visitorIdentity("", SECRET, PREVIOUS);
  const stub = { selectVisitorBundle: vi.fn().mockResolvedValue({ landingId: "L1", offerId: "O2" }) };
  const namespace = { idFromName: vi.fn((name: string) => name), get: vi.fn(() => stub) };
  const cache = {
    get: vi.fn(() => {
      throw new Error("Stale KV must not authorize CTA binding");
    }),
  };
  const write = vi.fn();
  const env = {
    DB: db,
    UNIQUE_DO: namespace,
    DOMAIN_CONFIG_CACHE: cache,
    CLICK_AE: { writeDataPoint: write },
    CLICK_TOKEN_SECRET: SECRET,
    CLICK_TOKEN_SECRET_PREVIOUS: PREVIOUS,
  } as unknown as Env;
  const request = (cookie = `${VISITOR_COOKIE_NAME}=${browser.token}`) =>
    new Request("https://tracker.example/cta/verified?campaignId=2&flowId=other&bind_visitors=s", {
      headers: { cookie },
    });
  return { db, env, browser, stub, namespace, prepare, cache, write, request };
}

describe("CTA visitor binding current authority", () => {
  it("uses the verified scope and existing cookie with current primary Campaign controls, without side effects", async () => {
    const f = await fixture();
    const binding = await (await helper())(f.request(), f.env, capability);
    expect(await binding(choice)).toEqual({ landingId: "L1", offerId: "O2" });
    const row = await f.db.prepare("SELECT binding_generation FROM campaigns WHERE id=1").first();
    expect(f.db.withSession).toHaveBeenCalledWith("first-primary");
    expect(f.namespace.idFromName).toHaveBeenCalledWith("1|unknown");
    expect(f.stub.selectVisitorBundle).toHaveBeenCalledWith({
      ...choice,
      visitorKey: f.browser.visitorKey,
      generation: row.binding_generation,
      flowId: "11",
      policy: "slo",
      ttlSeconds: 3600,
    });
    expect(f.cache.get).not.toHaveBeenCalled();
    expect(f.write).not.toHaveBeenCalled();
    expect(f.prepare).toHaveBeenCalledTimes(1);
  });

  it("uses visitorShardName with request.cf.colo and env.UNIQUE_SCOPE (#1746 PR 1.3)", async () => {
    const f = await fixture();
    const bind = await helper();
    const reqWithColo = f.request();
    Object.defineProperty(reqWithColo, "cf", { value: { colo: "HKG" } });
    await bind(reqWithColo, f.env, capability);
    expect(f.namespace.idFromName).toHaveBeenLastCalledWith("1|HKG");

    await bind(reqWithColo, { ...f.env, UNIQUE_SCOPE: "global" }, capability);
    expect(f.namespace.idFromName).toHaveBeenLastCalledWith("1");
  });

  it("rereads the changed policy epoch and seconds TTL instead of keeping entry configuration", async () => {
    const f = await fixture();
    const initial = await (await helper())(f.request(), f.env, capability);
    await initial(choice);
    const old = f.stub.selectVisitorBundle.mock.calls[0][0];
    f.db.exec("UPDATE campaigns SET bind_visitors='sl',cookies_ttl=90 WHERE id=1");
    const updated = await (await helper())(f.request(), f.env, capability);
    await updated(choice);
    const current = f.stub.selectVisitorBundle.mock.calls[1][0];
    expect(current).toMatchObject({ visitorKey: old.visitorKey, policy: "sl", ttlSeconds: 90 });
    expect(current.generation).not.toBe(old.generation);
  });

  it("uses the existing default TTL for a null Campaign override", async () => {
    const f = await fixture();
    f.db.exec("UPDATE campaigns SET cookies_ttl=NULL WHERE id=1");
    await (
      await (
        await helper()
      )(f.request(), f.env, capability)
    )(choice);
    expect(f.stub.selectVisitorBundle.mock.calls[0][0]).toMatchObject({ ttlSeconds: 86400 });
  });

  it.each(["privacy", "main"])("permits the defined missing-row defaults beside a valid %s row", async (key) => {
    const f = await fixture();
    await f.db
      .prepare("INSERT INTO app_settings(key,value) VALUES(?,?)")
      .bind(key, key === "privacy" ? '{"allowCollectingData":true}' : '{"trackingCookies":true}')
      .run();
    expect(await (await helper())(f.request(), f.env, capability)).toBeTypeOf("function");
  });

  it.each([
    ["privacy", '{"allowCollectingData":false}'],
    ["main", '{"trackingCookies":false}'],
    ["privacy", "{}"],
    ["main", "{}"],
    ["privacy", '{"allowCollectingData":"true"}'],
    ["main", '{"trackingCookies":1}'],
    ["privacy", "null"],
    ["main", "[]"],
    ["privacy", "invalid-json"],
    ["main", `{"trackingCookies":true,"other":"${"a".repeat(65_536)}"}`],
  ])("skips affinity for disabled or malformed current %s setting", async (key, value) => {
    const f = await fixture();
    await f.db.prepare("INSERT INTO app_settings(key,value) VALUES(?,?)").bind(key, value).run();
    expect(await (await helper())(f.request(), f.env, capability)).toBeUndefined();
    expect(f.namespace.get).not.toHaveBeenCalled();
  });

  it.each([{ privacy: false }, { collectClicks: false }])(
    "skips signed privacy/collect denial before any database access: %j",
    async (over) => {
      const f = await fixture();
      expect(await (await helper())(f.request(), f.env, { ...capability, ...over })).toBeUndefined();
      expect(f.db.withSession).not.toHaveBeenCalled();
      expect(f.namespace.get).not.toHaveBeenCalled();
    },
  );

  it.each([
    "UPDATE campaigns SET bind_visitors=NULL WHERE id=1",
    "UPDATE campaigns SET bind_visitors='s' WHERE id=1",
    "UPDATE campaigns SET bind_visitors='unknown' WHERE id=1",
    "UPDATE campaigns SET binding_generation='' WHERE id=1",
    "UPDATE campaigns SET binding_generation='" + "a".repeat(129) + "' WHERE id=1",
    "UPDATE campaigns SET cookies_ttl=0 WHERE id=1",
    "UPDATE campaigns SET cookies_ttl=31536001 WHERE id=1",
    "UPDATE campaigns SET state='inactive' WHERE id=1",
    "UPDATE campaigns SET archived_at='2026-11-10' WHERE id=1",
  ])("does not manufacture affinity for ineligible current Campaign controls: %s", async (sql) => {
    const f = await fixture();
    f.db.exec(sql);
    expect(await (await helper())(f.request(), f.env, capability)).toBeUndefined();
    expect(f.namespace.get).not.toHaveBeenCalled();
  });

  it("skips a missing Campaign", async () => {
    const f = await fixture();
    expect(await (await helper())(f.request(), f.env, { ...capability, campaignId: "999" })).toBeUndefined();
    expect(f.namespace.get).not.toHaveBeenCalled();
  });

  it.each(["session", "query", "missing-session", "namespace"])(
    "limits %s failure to disabled binding",
    async (failure) => {
      const f = await fixture();
      if (failure === "missing-session") f.db.withSession = undefined;
      else if (failure === "session")
        f.db.withSession = () => {
          throw new Error("private authority failure");
        };
      else if (failure === "query")
        f.prepare.mockImplementation(() => {
          throw new Error("private SQL failure");
        });
      else
        f.namespace.get.mockImplementation(() => {
          throw new Error("private DO failure");
        });
      await expect((await helper())(f.request(), f.env, capability)).resolves.toBeUndefined();
      expect(f.stub.selectVisitorBundle).not.toHaveBeenCalled();
    },
  );

  it("stops waiting for stalled primary authority after one second without creating affinity later", async () => {
    const f = await fixture();
    const bind = await helper();
    let start!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    let release!: (value: unknown) => void;
    const first = vi.fn(() => {
      start();
      return new Promise((resolve) => {
        release = resolve;
      });
    });
    f.prepare.mockImplementation(() => ({ bind: () => ({ first }) }) as never);
    vi.useFakeTimers();
    try {
      let settled = false;
      const result = bind(f.request(), f.env, capability).then((value: IndependentTargetBinding | undefined) => {
        settled = true;
        return value;
      });
      await started;
      await vi.advanceTimersByTimeAsync(999);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(settled).toBe(true);
      expect(await result).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
      release({
        id: 1,
        bind_visitors: "slo",
        binding_generation: "current-generation",
        cookies_ttl: 3600,
        privacy_key: null,
        main_key: null,
      });
      await vi.advanceTimersByTimeAsync(1);
      expect(f.db.withSession).toHaveBeenCalledTimes(1);
      expect(first).toHaveBeenCalledTimes(1);
      expect(f.namespace.get).not.toHaveBeenCalled();
      expect(f.stub.selectVisitorBundle).not.toHaveBeenCalled();
      expect(f.write).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["success", "rejection"])("clears the primary deadline after query %s", async (outcome) => {
    const f = await fixture();
    const bind = await helper();
    if (outcome === "rejection")
      f.prepare.mockImplementation(
        () => ({ bind: () => ({ first: () => Promise.reject(new Error("private primary rejection")) }) }) as never,
      );
    vi.useFakeTimers();
    try {
      const binding = await bind(f.request(), f.env, capability);
      if (outcome === "success") expect(binding).toBeTypeOf("function");
      else expect(binding).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("preserves a later visitor storage rejection rather than selecting an unbound target", async () => {
    const f = await fixture();
    const binding = await (await helper())(f.request(), f.env, capability);
    f.stub.selectVisitorBundle.mockRejectedValueOnce(new Error("visitor storage failed"));
    await expect(binding(choice)).rejects.toThrow("visitor storage failed");
    expect(f.stub.selectVisitorBundle).toHaveBeenCalledTimes(1);
  });
});

describe("CTA existing visitor cookie requirement", () => {
  it("uses a previous-key cookie without changing visitor identity", async () => {
    const f = await fixture();
    const old = await visitorIdentity("", PREVIOUS, "");
    const binding = await (await helper())(f.request(`${VISITOR_COOKIE_NAME}=${old.token}`), f.env, capability);
    await binding(choice);
    expect(f.stub.selectVisitorBundle.mock.calls[0][0]).toMatchObject({ visitorKey: old.visitorKey });
  });

  it.each(["missing", "unsigned", "tampered", "duplicated", "oversized", "old-key", "empty-secret"])(
    "does not create persistent visitor state for a %s cookie",
    async (kind) => {
      const f = await fixture();
      let cookie = `${VISITOR_COOKIE_NAME}=${f.browser.token}`;
      if (kind === "missing") cookie = "other=123";
      if (kind === "unsigned") cookie = `${VISITOR_COOKIE_NAME}=raw-visitor-id`;
      if (kind === "tampered") cookie += "x";
      if (kind === "duplicated") cookie += `; ${cookie}`;
      if (kind === "oversized") cookie += `; large=${"a".repeat(8192)}`;
      if (kind === "old-key")
        cookie = `${VISITOR_COOKIE_NAME}=${(await visitorIdentity("", "unknown-retired-key", "")).token}`;
      if (kind === "empty-secret") f.env.CLICK_TOKEN_SECRET = "";
      expect(await (await helper())(f.request(cookie), f.env, capability)).toBeUndefined();
      expect(f.db.withSession).not.toHaveBeenCalled();
      expect(f.namespace.get).not.toHaveBeenCalled();
    },
  );
});
