import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildW3cTraceparent,
  extractClickIdFromLocation,
  parseThreePlaneArgs,
  runThreePlaneSmoke,
  verifyAntiMixupHeaders,
} from "./three-plane-smoke.mjs";

test("buildW3cTraceparent generates valid 00-<32hex>-<16hex>-01 header", () => {
  const { traceId, traceparent } = buildW3cTraceparent();
  assert.match(traceId, /^[0-9a-f]{32}$/);
  assert.match(traceparent, new RegExp(`^00-${traceId}-[0-9a-f]{16}-01$`));
});

test("verifyAntiMixupHeaders requires private + no-store on /go responses", () => {
  assert.equal(verifyAntiMixupHeaders(new Headers({ "cache-control": "private, no-store, max-age=0" })).ok, true);
  assert.equal(verifyAntiMixupHeaders(new Headers({ "cache-control": "public, max-age=3600" })).ok, false);
  assert.equal(verifyAntiMixupHeaders(new Headers()).ok, false);
});

test("extractClickIdFromLocation parses subid / clickid / uid query params", () => {
  assert.equal(extractClickIdFromLocation("https://merchant.example/p?subid=abc.123"), "abc.123");
  assert.equal(extractClickIdFromLocation("https://merchant.example/p?uid=xyz.999"), "xyz.999");
  assert.equal(extractClickIdFromLocation("not-a-url"), null);
});

test("parseThreePlaneArgs parses origins, keys, and go-path", () => {
  const parsed = parseThreePlaneArgs([
    "--tracker",
    "https://p.isuyee.com",
    "--emdash",
    "https://em.isuyee.com",
    "--agent",
    "https://agent.isuyee.com",
    "--go-path",
    "/go?offer_id=test-offer",
  ]);
  assert.equal(parsed.trackerOrigin, "https://p.isuyee.com");
  assert.equal(parsed.emdashOrigin, "https://em.isuyee.com");
  assert.equal(parsed.agentOrigin, "https://agent.isuyee.com");
  assert.equal(parsed.goPath, "/go?offer_id=test-offer");
});

test("runThreePlaneSmoke verifies tracker v1 capabilities, W3C traceparent echo, agent health, and concurrent emdash /go isolation", async () => {
  let goCounter = 0;
  const mockFetch = async (url, init = {}) => {
    const u = String(url);
    const headers = new Headers(init.headers);
    const tp = headers.get("traceparent") ?? "";
    const traceId = tp.split("-")[1] ?? "";

    if (u.endsWith("/api/health")) {
      return new Response(JSON.stringify({ status: "ok", environment: "prod", db: "1.69.0" }), { status: 200 });
    }
    if (u.endsWith("/api/v1/capabilities")) {
      assert.equal(headers.get("authorization"), "Bearer trk_test_read");
      return new Response(
        JSON.stringify({
          ok: true,
          success: true,
          data: { apiVersion: "v1", endpoints: [{ path: "/api/v1/capabilities" }] },
        }),
        {
          status: 200,
          headers: { "cache-control": "no-store", "x-trace-id": traceId },
        },
      );
    }
    if (u.endsWith("/health")) {
      return new Response(JSON.stringify({ status: "ok", service: "agent-feishu-hub" }), { status: 200 });
    }
    if (u.includes("/go?offer_id=")) {
      goCounter += 1;
      return new Response(null, {
        status: 302,
        headers: {
          location: `https://merchant.example/buy?subid=clk_${goCounter}`,
          "cache-control": "private, no-store, max-age=0",
        },
      });
    }
    return new Response("not found", { status: 404 });
  };

  const report = await runThreePlaneSmoke(
    {
      trackerOrigin: "https://p.isuyee.com",
      emdashOrigin: "https://em.isuyee.com",
      agentOrigin: "https://agent.isuyee.com",
      trackerReadKey: "trk_test_read",
      goPath: "/go?offer_id=demo",
    },
    mockFetch,
  );

  assert.equal(report.ok, true);
  assert.equal(report.checks.trackerHealth.ok, true);
  assert.equal(report.checks.trackerCapabilities.ok, true);
  assert.equal(report.checks.trackerCapabilities.tracePropagated, true);
  assert.equal(report.checks.agentHealth.ok, true);
  assert.equal(report.checks.emdashGoIsolation.ok, true);
  assert.notEqual(report.checks.emdashGoIsolation.clickIds[0], report.checks.emdashGoIsolation.clickIds[1]);
});

test("runThreePlaneSmoke fails emdashGoIsolation when two concurrent visitors receive identical clickId", async () => {
  const mockFetch = async (url) => {
    const u = String(url);
    if (u.endsWith("/api/health")) return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (u.endsWith("/health")) return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    if (u.includes("/go?")) {
      return new Response(null, {
        status: 302,
        headers: {
          location: "https://merchant.example/buy?subid=SAME_CLICK_ID",
          "cache-control": "private, no-store, max-age=0",
        },
      });
    }
    return new Response("not found", { status: 404 });
  };

  const report = await runThreePlaneSmoke(
    {
      trackerOrigin: "https://p.isuyee.com",
      emdashOrigin: "https://em.isuyee.com",
      agentOrigin: "https://agent.isuyee.com",
      goPath: "/go?offer_id=demo",
    },
    mockFetch,
  );

  assert.equal(report.ok, false);
  assert.equal(report.checks.emdashGoIsolation.ok, false);
  assert.equal(report.checks.emdashGoIsolation.reason, "duplicate_click_id_mixup");
});
