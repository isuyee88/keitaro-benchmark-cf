import test from "node:test";
import assert from "node:assert/strict";
import {
  CLIENTS,
  NETWORKS,
  loadMatrix,
  parseArgs,
  resolveTarget,
  resolveProxyServer,
  edgeFromPingBody,
  edgeRttMs,
  computeRtt,
  makeRecord,
  validateRecord,
  percentiles,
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

test("percentiles", () => {
  assert.deepEqual(percentiles([10, 30, 20]), { min: 10, median: 20, p95: 30 });
  assert.equal(percentiles([]), null);
});

test("edgeFromPingBody normalizes the ping JSON", () => {
  assert.deepEqual(
    edgeFromPingBody({
      clientTcpRtt: 12,
      clientQuicRtt: 0,
      httpProtocol: "HTTP/2",
      colo: "AMS",
      asn: "136199",
      asOrganization: "CHINANET Guangdong province network",
    }),
    {
      clientTcpRtt: 12,
      clientQuicRtt: 0,
      httpProtocol: "HTTP/2",
      colo: "AMS",
      asn: "136199",
      asOrganization: "CHINANET Guangdong province network",
    },
  );
  assert.deepEqual(edgeFromPingBody(null), {
    clientTcpRtt: null,
    clientQuicRtt: null,
    httpProtocol: null,
    colo: null,
    asn: null,
    asOrganization: null,
  });
  assert.deepEqual(edgeFromPingBody({ clientTcpRtt: "fast", colo: "" }), {
    clientTcpRtt: null,
    clientQuicRtt: null,
    httpProtocol: null,
    colo: null,
    asn: null,
    asOrganization: null,
  });
});

test("edgeRttMs selects the RTT value per protocol", () => {
  assert.equal(edgeRttMs({ clientTcpRtt: 12, clientQuicRtt: 0, httpProtocol: "HTTP/2" }), 12);
  assert.equal(edgeRttMs({ clientTcpRtt: 0, clientQuicRtt: 227, httpProtocol: "HTTP/3" }), 227);
  assert.equal(edgeRttMs({ clientTcpRtt: null, clientQuicRtt: 50, httpProtocol: "HTTP/2" }), 50);
  assert.equal(edgeRttMs({ clientTcpRtt: null, clientQuicRtt: null, httpProtocol: null }), null);
});

test("computeRtt computes diff and ratio across HTTP/2, HTTP/3 and null branches", () => {
  assert.deepEqual(computeRtt({ clientTcpRtt: 12, clientQuicRtt: 0, httpProtocol: "HTTP/2" }, 14.5), {
    rttDiffMs: 2.5,
    rttRatio: 1.2,
  });
  assert.deepEqual(computeRtt({ clientTcpRtt: 0, clientQuicRtt: 227, httpProtocol: "HTTP/3" }, 240), {
    rttDiffMs: 13,
    rttRatio: 1.1,
  });
  assert.deepEqual(computeRtt({ clientTcpRtt: null, clientQuicRtt: null, httpProtocol: null }, 5), {
    rttDiffMs: null,
    rttRatio: null,
  });
  assert.deepEqual(computeRtt({ clientTcpRtt: 12, clientQuicRtt: 0, httpProtocol: "HTTP/2" }, null), {
    rttDiffMs: null,
    rttRatio: null,
  });
});

test("record shape validates for a synthetic ok record (HTTP/2)", () => {
  const record = makeRecord({
    runId: "botlab-test-1",
    client: "playwright",
    network: "direct",
    target: "https://p.isuyee.com/",
    edge: {
      clientTcpRtt: 12,
      clientQuicRtt: 0,
      httpProtocol: "HTTP/2",
      colo: "AMS",
      asn: "136199",
      asOrganization: "CHINANET",
    },
    nav: { dns: 12.3, connect: 8.1, tls: 11.2, ttfb: 45.6, response: 300.4 },
    ping: { min: 14.5, median: 15, p95: 16.2 },
    status: "ok",
  });
  assert.deepEqual(validateRecord(record), []);
  assert.equal(record.colo, "AMS");
  assert.equal(record.httpProtocol, "HTTP/2");
  assert.equal(record.clientTcpRtt, 12);
  assert.equal(record.clientQuicRtt, 0);
  assert.equal(record.asn, "136199");
  assert.equal(record.asOrganization, "CHINANET");
  assert.equal(record.ping.p95, 16.2);
  assert.equal(record.rttDiffMs, 2.5);
  assert.equal(record.rttRatio, 1.2);
});

test("record shape uses QUIC RTT for HTTP/3 and stores null edge on 404", () => {
  const h3 = makeRecord({
    runId: "botlab-test-2",
    client: "node-fetch",
    network: "dc-cross-region",
    target: "https://p.isuyee.com/",
    edge: {
      clientTcpRtt: 0,
      clientQuicRtt: 227,
      httpProtocol: "HTTP/3",
      colo: "FRA",
      asn: "16509",
      asOrganization: "Amazon",
    },
    nav: { dns: null, connect: null, tls: null, ttfb: 40, response: null },
    ping: { min: 240, median: 241, p95: 245 },
    status: "ok",
  });
  assert.deepEqual(validateRecord(h3), []);
  assert.equal(h3.rttDiffMs, 13);
  assert.equal(h3.rttRatio, 1.1);

  const notFound = makeRecord({
    runId: "botlab-test-3",
    client: "curl",
    network: "residential",
    target: "https://p.isuyee.com/",
    edge: null,
    nav: { dns: null, connect: null, tls: null, ttfb: 10.5, response: null },
    ping: null,
    status: "ok",
  });
  assert.deepEqual(validateRecord(notFound), []);
  assert.equal(notFound.colo, null);
  assert.equal(notFound.httpProtocol, null);
  assert.equal(notFound.clientTcpRtt, null);
  assert.equal(notFound.clientQuicRtt, null);
  assert.equal(notFound.asn, null);
  assert.equal(notFound.rttDiffMs, null);
  assert.equal(notFound.rttRatio, null);
});

test("record shape accepts a skipped status", () => {
  const skipped = makeRecord({
    runId: "botlab-test-4",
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
