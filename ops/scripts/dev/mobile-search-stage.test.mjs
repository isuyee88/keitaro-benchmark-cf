import assert from "node:assert/strict";
import test from "node:test";
import {
  allowBrowserRequest,
  finishMobileSearchStage,
  guardRoute,
  readSample,
  verifyCampaignResponse,
} from "./mobile-search-stage.mjs";

const base = "http://127.0.0.1:8815";
const sample = { id: "548", name: "Campaign Mobile", query: "Mobile" };
const request = (path, type = "fetch", method = "GET") => ({
  url: () => (path.startsWith("/") ? base + path : path),
  resourceType: () => type,
  method: () => method,
});
const allowed = (path, type, method) => allowBrowserRequest(base, request(path, type, method), sample);

test("requires a bounded literal query and a positive canonical Campaign ID", () => {
  assert.deepEqual(readSample({ ...sample, id: 548 }), sample);
  for (const extra of [
    { id: "01" },
    { id: 0 },
    { name: " Campaign Mobile" },
    { query: "M" },
    { query: "Other" },
    { token: "unexpected" },
  ]) {
    assert.throws(() => readSample({ ...sample, ...extra }));
  }
});

test("restricts reads to the expected routes, values and resource types", () => {
  assert.equal(allowed("/offers", "document"), true);
  assert.equal(allowed("/api/admin/campaigns?limit=5&offset=0&q=Mobile"), true);
  assert.equal(allowed("/api/admin/campaigns?limit=25&offset=0&q=Campaign+Mobile&sort=created_at&order=desc"), true);
  for (const entity of ["sources", "groups", "networks"]) {
    assert.equal(allowed(`/api/admin/${entity}?limit=250&offset=0&sort=id&order=asc`), true);
    assert.equal(allowed(`/api/admin/${entity}?limit=250&offset=250&sort=id&order=asc`), true);
    assert.equal(allowed(`/api/admin/${entity}?limit=250&offset=200&sort=id&order=asc`), false);
    assert.equal(allowed(`/api/admin/${entity}?limit=250&offset=0&sort=name&order=asc`), false);
  }
  assert.equal(allowed("/api/branding/logo?v=" + "a".repeat(32), "image"), true);
  assert.equal(allowed("/web/src/main.tsx?t=1234", "script"), true);
  for (const [path, type, method] of [
    ["/offers?q=other", "document"],
    ["/", "document"],
    ["/api/bootstrap/dashboard"],
    ["/api/admin/campaigns/archive"],
    ["/api/admin/campaigns?limit=5&offset=0&q=Other"],
    ["/api/admin/campaigns?limit=5&offset=0&q=Mobile&q=Mobile"],
    ["/api/admin/campaigns?limit=25&offset=1&q=Mobile&sort=created_at&order=desc"],
    ["/api/admin/campaigns?limit=5&offset=0&q=Mobile", "fetch", "POST"],
    ["/api/admin/campaigns?limit=5&offset=0&q=Mobile", "script"],
    ["/web/src/main.tsx?raw", "script"],
    ["/api/branding/logo?v=malformed", "image"],
    ["http://127.0.0.1:8816/api/branding"],
    ["http://user:pass@127.0.0.1:8815/api/branding"],
  ])
    assert.equal(allowed(path, type, method), false, path);
});

test("denies before forwarding and refuses a redirect from an approved path", async () => {
  for (const path of ["/api/bootstrap/dashboard", "/api/branding"]) {
    const events = [];
    await guardRoute(
      {
        request: () => request(path),
        fetch: async ({ maxRedirects, maxRetries }) => {
          assert.equal(maxRedirects, 0);
          assert.equal(maxRetries, 0);
          events.push("fetch");
          return { status: () => 302 };
        },
        fulfill: async () => events.push("fulfill"),
        abort: async () => events.push("abort"),
      },
      base,
      sample,
      () => events.push("denied"),
    );
    assert.deepEqual(events, path.endsWith("branding") ? ["fetch", "denied", "abort"] : ["denied", "abort"]);
  }
});

test("matches the default today report window instead of an unbounded report query", () => {
  const now = Date.parse("2026-11-28T11:16:00.000Z");
  const params = new URLSearchParams({
    dim: "campaignId",
    since_iso: "2026-11-27T16:00:00.000Z",
    metrics: "1",
    until_iso: "2026-11-28T11:15:00.000Z",
  });
  const check = () => allowBrowserRequest(base, request(`/api/report/over?${params}`), sample, now);
  assert.equal(check(), true);
  params.set("since_iso", "2026-11-26T16:00:00.000Z");
  assert.equal(check(), false);
  params.set("since_iso", "2026-11-27T16:00:00.000Z");
  params.set("until_iso", "2026-11-28T10:00:00.000Z");
  assert.equal(check(), false);
  params.set("until_iso", "2026-11-28T11:15:00.000Z");
  params.set("campaign_id", "548");
  assert.equal(check(), false);
});

test("requires the exact Campaign and a valid total", () => {
  const row = { id: 548, name: sample.name };
  assert.equal(verifyCampaignResponse({ ok: true, rows: [row], total: 1 }, sample, 5), 1);
  for (const invalid of [
    { rows: [{ ...row, id: 547 }], total: 1 },
    { rows: [{ ...row, name: "Other" }], total: 1 },
    { rows: [row, row], total: 2 },
    { rows: [row], total: 0 },
    { rows: [row], total: "1" },
  ]) {
    assert.throws(() => verifyCampaignResponse({ ok: true, ...invalid }, sample, 5));
  }
});

test("runs every cleanup and publishes only after cleanup and final verification", async () => {
  for (const failure of [undefined, "journey", "browser", "server", "final-source", "publish"]) {
    const events = [];
    const step = (phase, value) => async () => {
      events.push(phase);
      if (failure === phase) throw new Error(phase);
      return value;
    };
    const result = finishMobileSearchStage({
      run: step("journey", 548),
      closes: [step("browser"), step("server")],
      verify: step("final-source"),
      publish: async (record) => {
        assert.equal(record, 548);
        await step("publish")();
      },
    });
    if (failure) await assert.rejects(result, new RegExp(failure));
    else await result;
    assert.deepEqual(events, [
      "journey",
      "browser",
      "server",
      ...(!failure || ["final-source", "publish"].includes(failure) ? ["final-source"] : []),
      ...(!failure || failure === "publish" ? ["publish"] : []),
    ]);
  }
});
