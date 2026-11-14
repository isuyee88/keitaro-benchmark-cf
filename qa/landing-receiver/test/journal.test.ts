import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LandingQaJournal } from "../src/journal";
import { JOURNAL_NAME, LIMITS, boundedBody, capability, parseRun, runHash } from "../src/contract";
import worker from "../src/worker";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
function journal() {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  const storage = {
    sql: {
      exec(sql: string, ...bindings: (string | number)[]) {
        if (sql.includes("CREATE TABLE")) {
          db.exec(sql);
          return;
        }
        const rows = db.prepare(sql).all(...bindings);
        return {
          toArray: () => rows,
          one: () => {
            if (rows.length !== 1) throw Error("expected one row");
            return rows[0];
          },
        };
      },
    },
    transactionSync<T>(callback: () => T): T {
      db.exec("BEGIN");
      try {
        const result = callback();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { db, service: new LandingQaJournal({ storage } as never, {} as never) };
}
const manifest = (name = "release-b") =>
  parseRun({
    run: name,
    ttlSeconds: 3600,
    cases: [
      { id: "normal" },
      { id: "campaign", receiver: { method: "POST", outcome: "success", scope: "campaign" } },
      { id: "source-fail", receiver: { method: "GET", outcome: "failure", scope: "source" } },
    ],
  });

describe("bounded durable QA journal with real SQLite statements", () => {
  it("is immutable, idempotent for reordered identical cases, and expires without renewing or deleting", async () => {
    const { service, db } = journal();
    const run = manifest();
    expect(await service.createRun(run, await runHash(run), 1000)).toEqual({
      ok: true,
      created: true,
      expiresAt: 3601000,
    });
    expect(await service.createRun({ ...run, cases: [...run.cases].reverse() }, await runHash(run), 9999999)).toEqual({
      ok: true,
      created: false,
      expiresAt: 3601000,
    });
    expect(await service.createRun({ ...run, ttlSeconds: 4000 }, "different", 1000)).toMatchObject({ status: 409 });
    expect(await service.readRun("no-such-run")).toBeNull();
    expect(await service.record(run.run, "normal", "lp", { capabilityHash: "hash" }, 2000)).toMatchObject({
      ok: true,
      sequence: 1,
    });
    expect(await service.record(run.run, "normal", "lp", {}, 3601000)).toMatchObject({ status: 410 });
    const read = await service.readRun(run.run);
    expect(read).toMatchObject({ eventCount: 1, expiresAt: 3601000, events: [{ kind: "lp", observedAt: 2000 }] });
    expect(db.prepare("SELECT COUNT(*) n FROM qa_cases").get()).toMatchObject({ n: 3 });
  });
  it("checks registration, method and every budget before appending any event", async () => {
    const { service, db } = journal();
    const run = manifest();
    await service.createRun(run, await runHash(run), 1000);
    expect(await service.record("unknown", "normal", "lp", {}, 1000)).toMatchObject({ status: 404 });
    expect(await service.record(run.run, "unknown", "lp", {}, 1000)).toMatchObject({ status: 404 });
    expect(await service.record(run.run, "normal", "receive", {}, 1000, "GET")).toMatchObject({
      code: "receiver_not_registered",
    });
    expect(await service.record(run.run, "campaign", "receive", {}, 1000, "GET")).toMatchObject({ status: 405 });
    expect(await service.record(run.run, "normal", "lp", { bad: "x".repeat(1025) }, 1000)).toMatchObject({
      status: 413,
    });
    for (const [sql, value] of [
      ["UPDATE qa_cases SET event_count=? WHERE case_id='normal'", LIMITS.eventsPerCase],
      ["UPDATE qa_runs SET event_count=?", LIMITS.eventsPerRun],
      ["UPDATE qa_budget SET event_count=?", LIMITS.eventsTotal],
    ] as const) {
      db.exec(
        "UPDATE qa_cases SET event_count=0; UPDATE qa_runs SET event_count=0; UPDATE qa_budget SET event_count=0",
      );
      db.prepare(sql).run(value);
      expect(await service.record(run.run, "normal", "lp", {}, 1000)).toMatchObject({
        code: "event_capacity",
        status: 429,
      });
    }
    expect(db.prepare("SELECT COUNT(*) n FROM qa_events").get()).toMatchObject({ n: 0 });
  });
  it("fails full run capacity explicitly while keeping old runs readable and idempotent", async () => {
    const { service } = journal();
    for (let index = 0; index < LIMITS.runs; index++) {
      const run = manifest(`r-${index}`);
      expect((await service.createRun(run, await runHash(run), 1000)).ok).toBe(true);
    }
    expect(await service.createRun(manifest("extra"), "hash", 1000)).toMatchObject({ status: 507 });
    expect((await service.readRun("r-0"))?.manifest.run).toBe("r-0");
  });
});

describe("Worker request boundary and browser evidence", () => {
  function setup() {
    const state = journal();
    const seenNames: string[] = [];
    const env = {
      QA_JOURNAL: {
        getByName: (name: string) => {
          seenNames.push(name);
          return state.service;
        },
      },
      QA_ADMIN_TOKEN: "a".repeat(32),
      QA_RECEIVER_TOKEN: "r".repeat(32),
    };
    const request = (path: string, init: RequestInit = {}) =>
      worker.fetch(new Request("https://landing-qa.isuyee.com" + path, init), env as never);
    const create = async (run = manifest()) =>
      request("/admin/runs", {
        method: "POST",
        headers: { authorization: "Bearer " + env.QA_ADMIN_TOKEN, "content-type": "application/json" },
        body: JSON.stringify(run),
      });
    return { ...state, env, seenNames, request, create };
  }
  const validSubid = () =>
    "a".repeat(22) +
    "." +
    Buffer.from(
      JSON.stringify({
        clickId: "root-click",
        campaignId: "22",
        offerId: "23",
        landingId: "41",
        flowId: "2",
        variant: "",
        issuedAt: new Date().toISOString(),
      }),
    ).toString("base64url");
  const receiverParams = () =>
    new URLSearchParams({
      key: "r".repeat(32),
      click_id: "root-click",
      conversion_id: "conv-id",
      campaign_id: "22",
      offer_id: "23",
      status: "sale",
    });
  it("requires literal Bearer authentication and rejects malformed bodies without storage writes", async () => {
    const { request, create, seenNames } = setup();
    expect((await request("/health")).status).toBe(200);
    expect((await request("/admin/runs/missing", { headers: { authorization: "a".repeat(32) } })).status).toBe(401);
    expect(
      (
        await request("/admin/runs", {
          method: "POST",
          headers: { authorization: "Bearer " + "a".repeat(32), "content-type": "text/plain" },
          body: "{}",
        })
      ).status,
    ).toBe(415);
    expect(
      (
        await request("/admin/runs", {
          method: "POST",
          headers: { authorization: "Bearer " + "a".repeat(32), "content-type": "application/json" },
          body: "{",
        })
      ).status,
    ).toBe(400);
    expect(seenNames).toEqual([]);
    expect((await create()).status).toBe(201);
    expect((await create()).status).toBe(200);
    expect((await create({ ...manifest(), ttlSeconds: 4000 })).status).toBe(409);
    expect(
      (await request("/admin/runs/missing", { headers: { authorization: "Bearer " + "a".repeat(32) } })).status,
    ).toBe(404);
  });
  it("returns a fixed CTA link, handles actual Offer token only in memory, and journals no complete credentials or URLs", async () => {
    const { request, create, service, seenNames } = setup();
    await create();
    const cta = "cte2." + "C".repeat(16) + "." + "e".repeat(48);
    const lp = await request("/lp/release-b/normal?_cta=" + cta);
    expect(lp.status).toBe(200);
    const lpHtml = await lp.text();
    expect(lpHtml).toContain(`href="https://p.isuyee.com/cta/${cta}"`);
    expect(lpHtml).toContain('rel="noreferrer"');
    expect(lp.headers.get("content-security-policy")).toMatch(/script-src 'self' 'nonce-[a-f0-9]+'/);
    expect(lp.headers.get("cache-control")).toBe("no-store");
    expect(lp.headers.get("cache-control")).not.toContain("no-transform");
    const token = validSubid();
    const offer = await request("/offer/release-b/normal?subid=" + token);
    expect(offer.status).toBe(200);
    const offerHtml = await offer.text();
    expect(offerHtml).toContain("__landingQa");
    expect(offerHtml).toContain("history.replaceState");
    expect(offerHtml).not.toContain(token);
    const read = await service.readRun("release-b");
    expect(read?.events).toHaveLength(2);
    const serialized = JSON.stringify(read);
    for (const forbidden of [cta, token, "root-click", "https://", "a".repeat(32), "r".repeat(32)])
      expect(serialized).not.toContain(forbidden);
    expect(new Set(seenNames)).toEqual(new Set([JOURNAL_NAME]));
  });
  it("records only preregistered Campaign and Source receivers, including deterministic failure", async () => {
    const { request, create, service } = setup();
    await create();
    const post = {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: receiverParams().toString(),
    };
    expect((await request("/receive/release-b/campaign", post)).status).toBe(200);
    expect((await request("/receive/release-b/source-fail?" + receiverParams())).status).toBe(503);
    expect((await request("/receive/release-b/campaign?" + receiverParams())).status).toBe(405);
    expect((await request("/receive/release-b/normal?" + receiverParams())).status).toBe(404);
    expect((await request("/receive/release-b/source-fail", post)).status).toBe(405);
    expect((await request("/receive/release-b/campaign?x=1", post)).status).toBe(415);
    expect(
      (await request("/receive/release-b/campaign", { ...post, headers: { "content-type": "application/json" } }))
        .status,
    ).toBe(415);
    expect((await service.readRun("release-b"))?.events.map((event) => event.facts)).toMatchObject([
      { scope: "campaign", outcome: "success" },
      { scope: "source", outcome: "failure" },
    ]);
  });
  it("rejects over-budget and expired navigation without returning a working link", async () => {
    const { request, create, db } = setup();
    await create();
    db.exec("UPDATE qa_cases SET event_count=64 WHERE case_id='normal'");
    expect((await request("/lp/release-b/normal?_cta=abc")).status).toBe(429);
    db.exec("UPDATE qa_runs SET expires_at=0");
    expect((await request("/lp/release-b/normal?_cta=abc")).status).toBe(410);
    expect(
      (await request("/admin/runs/release-b", { headers: { authorization: "Bearer " + "a".repeat(32) } })).status,
    ).toBe(200);
  });
  it("bounds streaming UTF-8 bodies and capability size, including absent and misleading length headers", async () => {
    expect(await boundedBody(new Request("https://local/", { method: "POST", body: "中文" }), 6)).toBe("中文");
    await expect(boundedBody(new Request("https://local/", { method: "POST", body: "中文" }), 5)).rejects.toMatchObject(
      { status: 413 },
    );
    await expect(
      boundedBody(new Request("https://local/", { headers: { "content-length": "999" } }), 5),
    ).rejects.toMatchObject({ status: 413 });
    expect(await boundedBody(new Request("https://local/"), 5)).toBe("");
    expect(() => capability(new URLSearchParams({ _cta: "x".repeat(8193) }))).toThrow();
    expect(() => capability(new URLSearchParams({ _cta: "<script>" }))).toThrow();
    const { request } = setup();
    expect((await request("/health?query=not-allowed")).status).toBe(400);
    expect((await request("/" + "x".repeat(16384))).status).toBe(414);
  });
});
