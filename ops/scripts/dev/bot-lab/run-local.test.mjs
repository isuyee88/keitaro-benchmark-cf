import test from "node:test";
import assert from "node:assert/strict";
import {
  CLIENTS,
  NETWORKS,
  loadMatrix,
  parseArgs,
  resolveTarget,
  resolveProxyServer,
  makeRecord,
  validateRecord,
  percentiles,
  coloFromCfRay,
  normalizeProtocol,
} from "./run-local.mjs";

test("parseArgs rejects unknown client/network", () => {
  assert.throws(() => parseArgs(["--client", "camoufox", "--network", "direct"]), /unknown client/);
  assert.throws(() => parseArgs(["--client", "playwright", "--network", "mobile"]), /unknown network/);
  assert.throws(() => parseArgs(["--client", "playwright"]), /missing --network/);
  assert.throws(() => parseArgs(["--network", "direct"]), /missing --client/);
  assert.throws(() => parseArgs(["--client", "playwright", "--network", "direct", "--runs", "0"]), /invalid --runs/);
  assert.throws(() => parseArgs(["--client", "playwright", "--network", "direct", "--runs", "x"]), /invalid --runs/);
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
});

test("parseArgs accepts a valid single cell and --all", () => {
  assert.deepEqual(parseArgs(["--client", "playwright", "--network", "direct", "--runs", "1"]), {
    client: "playwright",
    network: "direct",
    runs: 1,
    all: false,
    help: false,
  });
  const all = parseArgs(["--all"]);
  assert.equal(all.all, true);
  assert.equal(all.runs, null);
  assert.throws(() => parseArgs(["--all", "--client", "playwright"]), /--all cannot be combined/);
});

test("matrix schema is valid", () => {
  const m = loadMatrix();
  assert.equal(m.version, 1);
  assert.deepEqual(m.clients, CLIENTS);
  assert.deepEqual(m.networks, NETWORKS);
  assert.equal(typeof m.runs, "number");
  assert.ok(m.runs >= 1);
  assert.equal(m.target.fromEnv, "BOT_LAB_TARGET");
  assert.ok(/^https?:\/\//.test(m.target.default));
  for (const n of ["dc-same-city", "dc-cross-region", "residential"]) {
    assert.ok(m.proxies[n], `missing proxy config for ${n}`);
    assert.equal(typeof m.proxies[n].fromEnv, "string");
    assert.equal(m.proxies[n].endpoint, null);
  }
  assert.equal(m.output, "tmp/bot-lab-results.jsonl");
});

test("resolveTarget and resolveProxyServer honor env and defaults", () => {
  const m = {
    target: { fromEnv: "BOT_LAB_TARGET", default: "https://p.isuyee.com/" },
    proxies: { "dc-cross-region": { fromEnv: "PX", endpoint: null } },
  };
  assert.equal(resolveTarget({}, m), "https://p.isuyee.com/");
  assert.equal(resolveTarget({ BOT_LAB_TARGET: " https://x.test " }, m), "https://x.test");
  assert.equal(resolveProxyServer("direct", {}, m), null);
  assert.equal(resolveProxyServer("dc-cross-region", {}, m), null);
  assert.equal(resolveProxyServer("dc-cross-region", { PX: "http://u:p@h:80" }, m), "http://u:p@h:80");
});

test("percentiles and header helpers", () => {
  assert.deepEqual(percentiles([10, 30, 20]), { min: 10, median: 20, p95: 30 });
  assert.equal(percentiles([]), null);
  assert.equal(coloFromCfRay("a5f75ac878afdca1-FRA"), "FRA");
  assert.equal(coloFromCfRay(null), null);
  assert.equal(normalizeProtocol("h3"), "HTTP/3");
  assert.equal(normalizeProtocol("2"), "HTTP/2");
  assert.equal(normalizeProtocol("1.1"), "HTTP/1.1");
});

test("record shape validates for a synthetic ok record", () => {
  const record = makeRecord({
    runId: "botlab-test-1",
    client: "playwright",
    network: "direct",
    target: "https://p.isuyee.com/",
    colo: "FRA",
    httpProtocol: "HTTP/3",
    nav: { dns: 12.3, connect: 8.1, tls: 11.2, ttfb: 45.6, response: 300.4 },
    ping: { min: 2.1, median: 2.3, p95: 2.9 },
    status: "ok",
  });
  assert.deepEqual(validateRecord(record), []);
  assert.equal(record.clientTcpRtt, null);
  assert.equal(record.clientQuicRtt, null);
  assert.equal(record.ping.p95, 2.9);
});

test("record shape accepts null ping (404) and skipped status", () => {
  const ok404 = makeRecord({
    runId: "botlab-test-2",
    client: "node-fetch",
    network: "dc-same-city",
    target: "https://p.isuyee.com/",
    nav: { dns: null, connect: null, tls: null, ttfb: 10.5, response: null },
    ping: null,
    status: "ok",
  });
  assert.deepEqual(validateRecord(ok404), []);
  const skipped = makeRecord({
    runId: "botlab-test-3",
    client: "curl",
    network: "residential",
    target: "https://p.isuyee.com/",
    status: "skipped",
  });
  assert.deepEqual(validateRecord(skipped), []);
  assert.equal(skipped.nav, null);
  assert.equal(skipped.ping, null);
});

test("invalid records are rejected", () => {
  assert.equal(validateRecord(null).length, 1);
  assert.ok(validateRecord({}).length > 0);
  const bad = makeRecord({
    runId: "",
    client: "bogus",
    network: "bogus",
    target: "not-a-url",
    status: "weird",
  });
  const errors = validateRecord(bad);
  assert.ok(errors.some((e) => e.includes("runId")));
  assert.ok(errors.some((e) => e.includes("unknown client")));
  assert.ok(errors.some((e) => e.includes("unknown network")));
  assert.ok(errors.some((e) => e.includes("invalid status")));
});
