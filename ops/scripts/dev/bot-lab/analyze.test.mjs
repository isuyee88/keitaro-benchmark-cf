import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { parseArgs, readRecords, p50p95, rttOf, groupStats, buildReport, renderMarkdown } from "./analyze.mjs";

// 合成样本：覆盖 direct vs 代理分离、HTTP/3 QUIC 回退、0/RTT 缺失、skipped/error 计数。
// 注意：这些是构造数据，只验证统计逻辑，不断言任何真实世界结论。
function rec(fields) {
  return {
    client: "playwright",
    network: "direct",
    target: "https://p.isuyee.com/",
    colo: null,
    httpProtocol: null,
    clientTcpRtt: null,
    clientQuicRtt: null,
    nav: null,
    ping: null,
    status: "ok",
    ...fields,
  };
}

const direct1 = rec({
  nav: { ttfb: 100 },
  ping: { min: 15 },
  clientTcpRtt: 10,
  clientQuicRtt: 0,
  httpProtocol: "HTTP/2",
  colo: "AMS",
});
const direct2 = rec({
  nav: { ttfb: 200 },
  ping: { min: 22 },
  clientTcpRtt: 11,
  clientQuicRtt: 0,
  httpProtocol: "HTTP/2",
  colo: "AMS",
});
const directSkip = rec({ network: "direct", status: "skipped" });
const directErr = rec({ network: "direct", status: "error" });

const cross1 = rec({
  client: "node-fetch",
  network: "dc-cross-region",
  nav: { ttfb: 300 },
  ping: { min: 150 },
  clientTcpRtt: 100,
  clientQuicRtt: 0,
  httpProtocol: "HTTP/2",
  colo: "FRA",
});
const cross2 = rec({
  client: "node-fetch",
  network: "dc-cross-region",
  nav: { ttfb: 400 },
  ping: { min: 240 },
  clientTcpRtt: 120,
  clientQuicRtt: 0,
  httpProtocol: "HTTP/2",
  colo: "FRA",
});

const quic = rec({
  client: "curl",
  network: "residential",
  nav: { ttfb: 50 },
  ping: { min: 240 },
  clientTcpRtt: 0,
  clientQuicRtt: 227,
  httpProtocol: "HTTP/3",
  colo: "LHR",
});
const zeroTcp = rec({
  client: "curl",
  network: "residential",
  nav: { ttfb: 60 },
  ping: { min: 50 },
  clientTcpRtt: 0,
  clientQuicRtt: null,
  httpProtocol: "HTTP/2",
  colo: "LHR",
});
const nullRtt = rec({
  client: "curl",
  network: "residential",
  nav: { ttfb: 70 },
  ping: { min: 90 },
  clientTcpRtt: null,
  clientQuicRtt: null,
  httpProtocol: null,
  colo: null,
});

const records = [direct1, direct2, directSkip, directErr, cross1, cross2, quic, zeroTcp, nullRtt];

test("p50p95 filters non-finite values and computes p50/p95", () => {
  assert.deepEqual(p50p95([1, 2, 3, 4, 5]), { n: 5, p50: 3, p95: 5 });
  assert.equal(p50p95([]), null);
  assert.deepEqual(p50p95([null, "x", undefined, 3]), { n: 1, p50: 3, p95: 3 });
});

test("rttOf honors HTTP/3 QUIC branch and excludes zero/null RTT", () => {
  // HTTP/3：clientTcpRtt=0 → 回退 clientQuicRtt=227；diff = 240 - 227 = 13，ratio = 1.1
  assert.deepEqual(rttOf(quic), { rttDiffMs: 13, rttRatio: 1.1 });
  // clientTcpRtt=0 且无 QUIC RTT → 不参与（diff/ratio 均为 null）
  assert.deepEqual(rttOf(zeroTcp), { rttDiffMs: null, rttRatio: null });
  // 全部缺失 → null
  assert.deepEqual(rttOf(nullRtt), { rttDiffMs: null, rttRatio: null });
});

test("groupStats separates direct vs proxy and counts skipped/error without timing", () => {
  const { totals, groups } = groupStats(records);
  assert.equal(totals.total, 9);
  assert.equal(totals.ok, 7);
  assert.equal(totals.skipped, 1);
  assert.equal(totals.error, 1);

  const byKey = Object.fromEntries(groups.map((g) => [`${g.client}/${g.network}`, g]));

  const direct = byKey["playwright/direct"];
  assert.equal(direct.count, 4);
  assert.deepEqual(direct.statusCounts, { ok: 2, skipped: 1, error: 1 });
  assert.deepEqual(direct.navTtfb, { n: 2, p50: 150, p95: 200 });
  assert.deepEqual(direct.pingMin, { n: 2, p50: 18.5, p95: 22 });
  assert.deepEqual(direct.rttDiffMs, { n: 2, p50: 8, p95: 11 });
  assert.deepEqual(direct.rttRatio, { n: 2, p50: 1.8, p95: 2 });
  assert.equal(direct.coloDistinct, 1);
  assert.equal(direct.coloSamples, 2);
  assert.equal(direct.coloTop, "AMS");
  assert.equal(direct.coloStability, 1);

  const cross = byKey["node-fetch/dc-cross-region"];
  assert.equal(cross.count, 2);
  assert.deepEqual(cross.statusCounts, { ok: 2, skipped: 0, error: 0 });
  assert.deepEqual(cross.rttDiffMs, { n: 2, p50: 85, p95: 120 });

  // 合成数据上的"分离"：直连 rttDiff p50 < 跨区代理 rttDiff p50（仅验证统计逻辑，非现实结论）
  assert.ok(direct.rttDiffMs.p50 < cross.rttDiffMs.p50);
  assert.ok(direct.pingMin.p50 < cross.pingMin.p50);

  const residential = byKey["curl/residential"];
  assert.equal(residential.count, 3);
  assert.deepEqual(residential.statusCounts, { ok: 3, skipped: 0, error: 0 });
  assert.deepEqual(residential.navTtfb, { n: 3, p50: 60, p95: 70 });
  assert.deepEqual(residential.pingMin, { n: 3, p50: 90, p95: 240 });
  // QUIC 样本计入 1 条；zero/null RTT 两条被排除
  assert.deepEqual(residential.rttDiffMs, { n: 1, p50: 13, p95: 13 });
  assert.deepEqual(residential.rttRatio, { n: 1, p50: 1.1, p95: 1.1 });
  assert.equal(residential.coloDistinct, 1);
  assert.equal(residential.coloSamples, 2);
  assert.equal(residential.coloTop, "LHR");
});

test("buildReport and renderMarkdown are deterministic", () => {
  const a = buildReport(records, "tmp/bot-lab-results.jsonl", "2026-11-24T00:00:00.000Z");
  const b = buildReport(records, "tmp/bot-lab-results.jsonl", "2026-11-24T00:00:00.000Z");
  assert.deepEqual(a, b);
  assert.equal(renderMarkdown(a), renderMarkdown(b));

  const md = renderMarkdown(a);
  assert.match(md, /# bot-lab RTT report/);
  assert.match(md, /playwright \| direct \| 4 \| 2 \| 1 \| 1/);
  assert.match(md, /node-fetch \| dc-cross-region \| 2 \| 2 \| 0 \| 0/);
  assert.match(md, /curl \| residential \| 3 \| 3 \| 0 \| 0/);
  assert.ok(!/[a-z]+:\/\/[^/\s]+@/.test(md), "markdown must not contain proxy URLs with credentials");
});

test("parseArgs resolves defaults relative to the input path", () => {
  assert.deepEqual(parseArgs(["a/b.jsonl"]), {
    jsonl: "a/b.jsonl",
    outJson: path.join("a", "rtt-report.json"),
    outMd: path.join("a", "rtt-report.md"),
    help: false,
    usage: false,
  });
  assert.deepEqual(parseArgs(["x.jsonl", "o1.json", "o2.md"]), {
    jsonl: "x.jsonl",
    outJson: "o1.json",
    outMd: "o2.md",
    help: false,
    usage: false,
  });
  assert.equal(parseArgs([]).usage, true);
  assert.equal(parseArgs(["--help"]).help, true);
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
  assert.throws(() => parseArgs(["a.jsonl", "b.json", "c.md", "d"]), /too many positional/);
});

test("readRecords parses JSONL and rejects malformed lines", async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const dir = mkdtempSync(path.join(tmpdir(), "analyze-test-"));
  try {
    const file = path.join(dir, "ok.jsonl");
    writeFileSync(file, '{"a":1}\n\n{"a":2}\n', "utf8");
    assert.deepEqual(readRecords(file), [{ a: 1 }, { a: 2 }]);

    const bad = path.join(dir, "bad.jsonl");
    writeFileSync(bad, '{"a":1}\nnot-json\n', "utf8");
    assert.throws(() => readRecords(bad), /invalid JSON on line 2/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
