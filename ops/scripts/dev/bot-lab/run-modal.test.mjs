import test from "node:test";
import assert from "node:assert/strict";
import { parseArgs } from "./run-modal.mjs";
import { CLIENTS, NETWORKS, makeRecord, validateRecord } from "./run-local.mjs";

test("parseArgs validates like the local runner and adds --target", () => {
  assert.throws(() => parseArgs(["--client", "camoufox", "--network", "direct"]), /unknown client/);
  assert.throws(() => parseArgs(["--client", "playwright", "--network", "mobile"]), /unknown network/);
  assert.throws(() => parseArgs(["--client", "playwright"]), /missing --network/);
  assert.throws(() => parseArgs(["--network", "direct"]), /missing --client/);
  assert.throws(() => parseArgs(["--client", "playwright", "--network", "direct", "--runs", "0"]), /invalid --runs/);
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
  assert.throws(
    () => parseArgs(["--client", "playwright", "--network", "direct", "--target", "ftp://x"]),
    /invalid --target/,
  );
});

test("parseArgs accepts a valid single cell, --all, and --target", () => {
  assert.deepEqual(parseArgs(["--client", "playwright", "--network", "direct", "--runs", "1"]), {
    client: "playwright",
    network: "direct",
    runs: 1,
    target: null,
    all: false,
    help: false,
  });
  const withTarget = parseArgs([
    "--client",
    "node-fetch",
    "--network",
    "dc-cross-region",
    "--target",
    "https://x.test/",
  ]);
  assert.equal(withTarget.target, "https://x.test/");
  const all = parseArgs(["--all"]);
  assert.equal(all.all, true);
  assert.throws(() => parseArgs(["--all", "--network", "direct"]), /--all cannot be combined/);
});

test("Modal-shaped records pass the shared validator", () => {
  // ok 记录：导航 + ping 实值 + edge（HTTP/2）。
  const ok = makeRecord({
    runId: "botlab-modal-1",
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
    nav: { dns: 3.2, connect: 8.1, tls: 11.2, ttfb: 45.6, response: 300.4 },
    ping: { min: 14.5, median: 15, p95: 16.2 },
    status: "ok",
  });
  assert.deepEqual(validateRecord(ok), []);
  assert.equal(ok.rttDiffMs, 2.5);
  assert.equal(ok.rttRatio, 1.2);

  // 生产 ping 404 回落：ping null、edge 全 null、rtt null。
  const noPing = makeRecord({
    runId: "botlab-modal-2",
    client: "curl",
    network: "residential",
    target: "https://p.isuyee.com/",
    edge: null,
    nav: { dns: null, connect: null, tls: null, ttfb: 10.5, response: null },
    ping: null,
    status: "ok",
  });
  assert.deepEqual(validateRecord(noPing), []);
  assert.equal(noPing.clientTcpRtt, null);
  assert.equal(noPing.rttDiffMs, null);

  // error 记录（运行期异常）：nav/ping 非必填。
  const errored = makeRecord({
    runId: "botlab-modal-3",
    client: "node-fetch",
    network: "dc-same-city",
    target: "https://p.isuyee.com/",
    status: "error",
  });
  assert.deepEqual(validateRecord(errored), []);
});

test("clients/networks exported by run-local match the Modal matrix", () => {
  assert.deepEqual(CLIENTS, ["real-chrome", "playwright", "node-fetch", "curl"]);
  assert.deepEqual(NETWORKS, ["direct", "dc-same-city", "dc-cross-region", "residential"]);
});
