import { describe, expect, it } from "vitest";
import { LIMITS, parseRun, parseRoute, parseOffer, parseReceiver, verifyCredential } from "../src/contract";
import worker from "../src/worker";

const run = { run: "release-b", ttlSeconds: 3600, cases: [{ id: "paired-before-302" }] };
const subid =
  "a".repeat(22) +
  "." +
  Buffer.from(
    JSON.stringify({
      clickId: "c392e409-c2e4-454f-b921-fce9cf9239c8",
      campaignId: "22",
      offerId: "23",
      landingId: "41",
      flowId: "2",
      sourceId: "3",
      variant: "",
      issuedAt: new Date().toISOString(),
    }),
  ).toString("base64url");

describe("fixed QA acceptance contract", () => {
  it("holds the complete navigation matrix plus bounded negatives without broad resources", () => {
    expect(LIMITS.casesPerRun).toBeGreaterThanOrEqual(64);
    expect(LIMITS.eventsPerRun).toBeGreaterThanOrEqual(512);
    expect(parseRun(run)).toEqual(run);
    expect(parseRoute("/lp/release-b/paired-before-302")).toEqual({
      kind: "lp",
      run: "release-b",
      caseId: "paired-before-302",
    });
    expect(parseRoute("/lp/release-b/nope/nested")).toBeNull();
    expect(parseRoute("/proxy/anything")).toBeNull();
  });
  it("rejects dangerous run identifiers, extra schema, duplicate cases and unbounded budgets", () => {
    for (const input of [
      null,
      [],
      {},
      { ...run, extra: true },
      { ...run, run: "../x" },
      { ...run, ttlSeconds: 0 },
      { ...run, ttlSeconds: 86401 },
      { ...run, cases: [] },
      { ...run, cases: [run.cases[0], run.cases[0]] },
      { ...run, cases: [{ id: "x", receiver: { method: "DELETE", outcome: "success", scope: "campaign" } }] },
      { ...run, cases: [{ id: "x", receiver: { method: "GET", outcome: "anything", scope: "campaign" } }] },
      { ...run, cases: [{ id: "x", receiver: { method: "GET", outcome: "success", scope: "network" } }] },
    ])
      expect(() => parseRun(input)).toThrow();
  });
  it("authenticates bounded credentials without echoing them", async () => {
    expect(await verifyCredential("x".repeat(32), "x".repeat(32))).toBe(true);
    expect(await verifyCredential("y".repeat(32), "x".repeat(32))).toBe(false);
    expect(await verifyCredential("short", "short")).toBe(false);
    expect(await verifyCredential(undefined, "x".repeat(32))).toBe(false);
    expect(await verifyCredential("x".repeat(32), "bad secret")).toBe(false);
  });
  it("retains only unverified attribution facts and hashes, never a full signed subid", async () => {
    const facts = await parseOffer(new URLSearchParams({ subid }));
    expect(facts).toMatchObject({ campaignId: "22", offerId: "23", landingId: "41", flowId: "2", sourceId: "3" });
    expect(JSON.stringify(facts)).not.toContain(subid);
    expect(JSON.stringify(facts)).not.toContain("c392e409-c2e4-454f-b921-fce9cf9239c8");
    for (const params of [
      new URLSearchParams(),
      new URLSearchParams({ subid: "invalid" }),
      new URLSearchParams(`subid=${subid}&subid=${subid}`),
      new URLSearchParams({ subid, _cta: "secret" }),
      new URLSearchParams({ subid: "a".repeat(22) + "." + Buffer.from("{}").toString("base64url") }),
    ])
      await expect(parseOffer(params)).rejects.toThrow();
  });
  it("accepts the 26-char short click reference without fabricating attribution facts", async () => {
    const short = "3F3WP3M48H88H86CT48HANASK6";
    await expect(parseOffer(new URLSearchParams({ subid: short }))).resolves.toEqual({ clickId: short });
    const lower = short.toLowerCase();
    await expect(parseOffer(new URLSearchParams({ subid: lower }))).resolves.toEqual({ clickId: lower });
    // Truncated/overlong values, a Crockford-excluded character and separators are not the short form.
    for (const value of ["0".repeat(25), "0".repeat(27), "0123456789ABCDEFGHJKMNPQRU", "3F3W-3M48H88H86CT48HANASK6"])
      await expect(parseOffer(new URLSearchParams({ subid: value }))).rejects.toThrow();
  });
  it("accepts the current attributionLocked token schema but never a mismatched type", async () => {
    const payload = JSON.parse(Buffer.from(subid.slice(23), "base64url").toString("utf8"));
    const locked = (value: unknown) =>
      "a".repeat(22) +
      "." +
      Buffer.from(JSON.stringify({ ...payload, attributionLocked: value })).toString("base64url");
    await expect(parseOffer(new URLSearchParams({ subid: locked(true) }))).resolves.toMatchObject({ offerId: "23" });
    await expect(parseOffer(new URLSearchParams({ subid: locked("true") }))).rejects.toThrow();
  });
  it("reports real version metadata and treats binding failures as unavailable", async () => {
    const env = {
      CF_VERSION_METADATA: { id: "actual-version", tag: "release-tag" },
      QA_JOURNAL: {
        getByName: () => {
          throw new TypeError("binding unavailable");
        },
      },
      QA_ADMIN_TOKEN: "a".repeat(32),
      QA_RECEIVER_TOKEN: "r".repeat(32),
    };
    const health = await worker.fetch(new Request("https://landing-qa.isuyee.com/health"), env as never);
    await expect(health.json()).resolves.toMatchObject({
      version: "actual-version",
      tag: "release-tag",
      execution: "versioned",
    });
    const failure = await worker.fetch(
      new Request("https://landing-qa.isuyee.com/admin/runs/missing", {
        headers: { authorization: "Bearer " + env.QA_ADMIN_TOKEN },
      }),
      env as never,
    );
    expect(failure.status).toBe(503);
    await expect(failure.json()).resolves.toEqual({ error: "unavailable" });
  });
  it("restricts outbound input to fixed attribution fields and hashes identifiers", async () => {
    const input = new URLSearchParams({
      key: "x".repeat(32),
      click_id: "click-id",
      conversion_id: "conv-id",
      campaign_id: "22",
      offer_id: "23",
      status: "sale",
      revenue: "1.25",
    });
    const facts = await parseReceiver(input);
    expect(facts).toMatchObject({ campaignId: "22", offerId: "23", status: "sale", revenue: "1.25" });
    expect(JSON.stringify(facts)).not.toMatch(/conv-id|click-id|xxxxxxxx/);
    for (const params of [
      new URLSearchParams(),
      new URLSearchParams(input.toString() + "&url=https://evil.test"),
      new URLSearchParams(input.toString() + "&status=sale"),
      new URLSearchParams({ ...Object.fromEntries(input), revenue: "Infinity" }),
    ])
      await expect(parseReceiver(params)).rejects.toThrow();
  });
  it("rejects unknown routes, methods and unauthenticated admin before even obtaining a DO", async () => {
    const env = {
      QA_JOURNAL: {
        getByName: () => {
          throw new Error("must not touch storage");
        },
      },
      QA_ADMIN_TOKEN: "a".repeat(32),
      QA_RECEIVER_TOKEN: "r".repeat(32),
    };
    for (const [path, init, status] of [
      ["/unknown", {}, 404],
      ["/health", { method: "POST" }, 405],
      ["/admin/runs", { method: "POST", body: "{}" }, 401],
      ["/receive/r/c", {}, 401],
      ["/lp/r/c?_cta=a&_cta=b", {}, 400],
      ["/lp/r/c?_cta=a&url=https://evil.test", {}, 400],
    ] as const) {
      const response = await worker.fetch(new Request("https://landing-qa.isuyee.com" + path, init), env as never);
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });
});
