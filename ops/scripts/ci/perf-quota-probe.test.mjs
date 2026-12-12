import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  DEFAULT_THRESHOLDS,
  evaluateProbeCohorts,
  formatProbeMarkdown,
  parseClickServerTiming,
  parseProbeArgs,
} from "./perf-quota-probe.mjs";

const execFileAsync = promisify(execFile);
const PROBE_SCRIPT = resolve("ops/scripts/ci/perf-quota-probe.mjs");

test("DEFAULT_THRESHOLDS exposes the 3 hard baselines and challenge target", () => {
  assert.deepEqual(DEFAULT_THRESHOLDS, {
    redirect302P95Ms: 150,
    challengeP95Ms: 120,
    cacheHitRateMinPercent: 98,
    maxReqPerClick: 2,
  });
});

test("parseProbeArgs parses defaults and custom CLI flags", () => {
  const def = parseProbeArgs([]);
  assert.equal(def.url, "");
  assert.equal(def.iterations, 50);
  assert.equal(def.warmup, 5);
  assert.equal(def.p95Ms, 150);
  assert.equal(def.cacheHitPct, 98);
  assert.equal(def.maxReqPerClick, 2);
  assert.equal(def.out, "");
  assert.equal(def.strict, false);
  assert.equal(def.help, false);

  const custom = parseProbeArgs([
    "--url",
    "https://trk.example.com/c/demo",
    "--iterations=20",
    "--warmup",
    "3",
    "--p95-ms",
    "120",
    "--cache-hit-pct=99.5",
    "--max-req-per-click",
    "1.5",
    "--out",
    "tmp/probe.json",
    "--strict",
  ]);
  assert.equal(custom.url, "https://trk.example.com/c/demo");
  assert.equal(custom.iterations, 20);
  assert.equal(custom.warmup, 3);
  assert.equal(custom.p95Ms, 120);
  assert.equal(custom.cacheHitPct, 99.5);
  assert.equal(custom.maxReqPerClick, 1.5);
  assert.equal(custom.out, resolve("tmp/probe.json"));
  assert.equal(custom.strict, true);
});

test("parseClickServerTiming: (a) edge/cookie-only estimates 1 req/click with 0 DO calls", () => {
  const parsed = parseClickServerTiming(
    "worker;dur=4.2, ph-start;dur=0, cfg-src:memo;dur=0, state-tier:edge;dur=0, unique-src:cookie-only;dur=0, cap-src:memo;dur=0",
  );
  assert.equal(parsed.cfgSrc, "memo");
  assert.equal(parsed.capSrc, "memo");
  assert.equal(parsed.uniqueSrc, "cookie-only");
  assert.equal(parsed.stateTier, "edge");
  assert.equal(parsed.workerDurMs, 4.2);
  assert.equal(parsed.doCalls, 0);
  assert.equal(parsed.d1Calls, 0);
  assert.equal(parsed.kvFallbackCalls, 0);
  assert.equal(parsed.estimatedWorkersReqs, 1);
  assert.ok(parsed.spans.includes("unique-src:cookie-only"));
});

test("parseClickServerTiming: (b) __trk_vh returning hit estimates 1 req/click and 0 DO", () => {
  const parsed = parseClickServerTiming(
    "worker;dur=3.8, cfg-src:cache;dur=0, state-tier:tracked;dur=0, unique-src:trk-vh;dur=0, cap-src:none;dur=0",
  );
  assert.equal(parsed.cfgSrc, "cache");
  assert.equal(parsed.capSrc, "none");
  assert.equal(parsed.uniqueSrc, "trk-vh");
  assert.equal(parsed.stateTier, "tracked");
  assert.equal(parsed.doCalls, 0);
  assert.equal(parsed.d1Calls, 0);
  assert.equal(parsed.estimatedWorkersReqs, 1);
});

test("parseClickServerTiming: (c) fresh visit with unique-batch + global-unique estimates 3 req/click (>2 gate)", () => {
  const parsed = parseClickServerTiming(
    "worker;dur=42.5, cfg-src:kv;dur=0, state-tier:exact;dur=0, unique-batch;dur=12.4, global-unique;dur=18.2, cap-src:memo;dur=0",
  );
  assert.equal(parsed.cfgSrc, "kv");
  assert.equal(parsed.capSrc, "memo");
  assert.equal(parsed.stateTier, "exact");
  assert.equal(parsed.workerDurMs, 42.5);
  assert.equal(parsed.doCalls, 2);
  assert.equal(parsed.kvFallbackCalls, 1);
  assert.equal(parsed.d1Calls, 0);
  assert.equal(parsed.estimatedWorkersReqs, 3);
});

test("parseClickServerTiming: (d) d1-live-config cache miss records d1Calls and cfgSrc=d1", () => {
  const parsed = parseClickServerTiming(
    "worker;dur=95.0, d1-live-config;dur=44.1, cfg-src:d1;dur=0, state-tier:tracked;dur=0, unique-src:cookie;dur=0, cap-src:d1;dur=0",
  );
  assert.equal(parsed.cfgSrc, "d1");
  assert.equal(parsed.capSrc, "d1");
  assert.equal(parsed.d1Calls, 2);
  assert.equal(parsed.doCalls, 0);
  assert.equal(parsed.estimatedWorkersReqs, 1);
});

function makeWarmSamples({ count = 200, durationMs = 20, d1MissCount = 0, doPerSample = [] }) {
  const samples = [];
  for (let i = 0; i < count; i += 1) {
    const isMiss = i < d1MissCount;
    const extraDo = doPerSample[i] ?? 0;
    const doSpans =
      extraDo === 0
        ? "unique-src:trk-vh;dur=0"
        : extraDo === 1
          ? "unique-batch;dur=10"
          : "unique-batch;dur=10, global-unique;dur=12";
    const cfgPart = isMiss ? "d1-live-config;dur=30, cfg-src:d1;dur=0" : "cfg-src:memo;dur=0";
    samples.push({
      cohort: i < count / 2 ? "warmFresh" : "warmReturning",
      durationMs: typeof durationMs === "function" ? durationMs(i) : durationMs,
      status: 302,
      serverTiming: `worker;dur=5.0, ${cfgPart}, state-tier:tracked;dur=0, ${doSpans}, cap-src:memo;dur=0`,
    });
  }
  return samples;
}

test("evaluateProbeCohorts: P95 latency gate passes at 149ms and fails at 151ms", () => {
  const passEval = evaluateProbeCohorts(makeWarmSamples({ count: 20, durationMs: 149 }));
  assert.equal(passEval.verdict.p95Passed, true);
  assert.equal(passEval.verdict.allPassed, true);

  const failEval = evaluateProbeCohorts(makeWarmSamples({ count: 20, durationMs: 151 }));
  assert.equal(failEval.verdict.p95Passed, false);
  assert.equal(failEval.verdict.allPassed, false);
  assert.ok(failEval.verdict.reasons.some((r) => r.includes("151ms")));
});

test("evaluateProbeCohorts: cache hit rate gate passes at 98.5% and fails at 97%", () => {
  // 200 samples, 3 misses => 197/200 = 98.5% (> 98% PASS)
  const passEval = evaluateProbeCohorts(makeWarmSamples({ count: 200, durationMs: 40, d1MissCount: 3 }));
  assert.equal(passEval.summary.cacheHitRatePercent, 98.5);
  assert.equal(passEval.verdict.cachePassed, true);
  assert.equal(passEval.verdict.allPassed, true);

  // 200 samples, 6 misses => 194/200 = 97% (<= 98% FAIL)
  const failEval = evaluateProbeCohorts(makeWarmSamples({ count: 200, durationMs: 40, d1MissCount: 6 }));
  assert.equal(failEval.summary.cacheHitRatePercent, 97);
  assert.equal(failEval.verdict.cachePassed, false);
  assert.equal(failEval.verdict.allPassed, false);
  assert.ok(failEval.verdict.reasons.some((r) => r.includes("97%")));
});

test("evaluateProbeCohorts: Workers req/click gate passes at 1.5 and fails at 2.2", () => {
  // 10 samples: 5 with 0 DO (1 req) + 5 with 1 DO (2 req) => avg 1.5 req/click (<= 2 PASS)
  const passEval = evaluateProbeCohorts(
    makeWarmSamples({
      count: 10,
      durationMs: 30,
      doPerSample: [1, 1, 1, 1, 1, 0, 0, 0, 0, 0],
    }),
  );
  assert.equal(passEval.summary.avgReqPerClick, 1.5);
  assert.equal(passEval.verdict.quotaPassed, true);
  assert.equal(passEval.verdict.allPassed, true);

  // 10 samples: 6 with 2 DO (3 req) + 4 with 0 DO (1 req) => (18+4)/10 = 2.2 req/click (> 2 FAIL)
  const failEval = evaluateProbeCohorts(
    makeWarmSamples({
      count: 10,
      durationMs: 30,
      doPerSample: [2, 2, 2, 2, 2, 2, 0, 0, 0, 0],
    }),
  );
  assert.equal(failEval.summary.avgReqPerClick, 2.2);
  assert.equal(failEval.verdict.quotaPassed, false);
  assert.equal(failEval.verdict.allPassed, false);
  assert.ok(failEval.verdict.reasons.some((r) => r.includes("2.2")));
});

test("formatProbeMarkdown renders Cold / Warm-Fresh / Warm-Returning cohorts and verdicts", () => {
  const samples = [
    {
      cohort: "cold",
      durationMs: 180,
      status: 302,
      serverTiming: "worker;dur=90, d1-live-config;dur=40, cfg-src:d1;dur=0, unique-batch;dur=10, cap-src:d1;dur=0",
    },
    ...makeWarmSamples({ count: 10, durationMs: 25, doPerSample: [1, 1, 1, 1, 1, 0, 0, 0, 0, 0] }),
  ];
  const evaluation = evaluateProbeCohorts(samples);
  const md = formatProbeMarkdown({
    url: "https://trk.example.com/c/1",
    timestamp: "2026-12-12T09:00:00.000Z",
    cookieReplayed: true,
    cookieNames: ["__trk_vh"],
    evaluation,
  });

  assert.match(md, /Click-Path Perf & Workers Quota Probe \(PASS\)/);
  assert.match(md, /Cold \(冷启动\/预热\)/);
  assert.match(md, /Warm-Fresh \(无 Cookie 新访客\)/);
  assert.match(md, /Warm-Returning \(带 Cookie 回访\)/);
  assert.match(md, /`__trk_vh` replayed/);
  assert.match(md, /cfg-src/);
});

test("live HTTP CLI probe replays __trk_vh cookie in Warm-Returning and exits 0 under --strict", async () => {
  let reqIndex = 0;
  let sawFreshWithoutCookie = 0;
  let sawReturningWithCookie = 0;
  let sawLandingFollow = 0;

  const server = http.createServer((req, res) => {
    if (req.url === "/landing") {
      sawLandingFollow += 1;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("landing");
      return;
    }

    reqIndex += 1;
    const cookieHeader = req.headers.cookie || "";
    const hasTrkVh = cookieHeader.includes("__trk_vh=v1.signed-test-token");

    if (hasTrkVh) {
      sawReturningWithCookie += 1;
      res.writeHead(302, {
        location: `http://127.0.0.1:${server.address().port}/landing?subid=ret-${reqIndex}`,
        "server-timing":
          "worker;dur=2.1, cfg-src:memo;dur=0, state-tier:tracked;dur=0, unique-src:trk-vh;dur=0, cap-src:memo;dur=0",
      });
      res.end();
      return;
    }

    sawFreshWithoutCookie += 1;
    const isColdFirst = reqIndex === 1;
    const timing = isColdFirst
      ? "worker;dur=35.0, d1-live-config;dur=20.0, cfg-src:d1;dur=0, state-tier:tracked;dur=0, unique-batch;dur=6.0, cap-src:d1;dur=0"
      : "worker;dur=6.5, cfg-src:memo;dur=0, state-tier:tracked;dur=0, unique-batch;dur=4.0, cap-src:memo;dur=0";

    res.writeHead(302, {
      location: `http://127.0.0.1:${server.address().port}/landing?subid=fresh-${reqIndex}`,
      "set-cookie": [
        "__trk_vh=v1.signed-test-token; Path=/; HttpOnly; SameSite=Lax",
        "uc=v1.legacy-cookie; Path=/; HttpOnly",
      ],
      "server-timing": timing,
    });
    res.end();
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const port = server.address().port;
  const tmpDir = mkdtempSync(join(tmpdir(), "perf-quota-probe-"));
  const outFile = join(tmpDir, "report.json");

  try {
    const { stdout } = await execFileAsync(process.execPath, [
      PROBE_SCRIPT,
      "--url",
      `http://127.0.0.1:${port}/c/demo`,
      "--warmup",
      "2",
      "--iterations",
      "12",
      "--out",
      outFile,
      "--strict",
    ]);

    assert.equal(sawLandingFollow, 0, "probe must use redirect: manual and never follow Location");
    assert.equal(sawFreshWithoutCookie, 8, "2 warmup + 6 warmFresh requests without Cookie");
    assert.equal(sawReturningWithCookie, 6, "6 warmReturning requests carrying captured Cookie");

    assert.match(stdout, /Click-Path Perf & Workers Quota Probe \(PASS\)/);
    assert.match(stdout, /__trk_vh/);

    const report = JSON.parse(readFileSync(outFile, "utf8"));
    assert.equal(report.cookieReplayed, true);
    assert.ok(report.cookieNames.includes("__trk_vh"));
    assert.equal(report.evaluation.cohorts.cold.samples, 2);
    assert.equal(report.evaluation.cohorts.warmFresh.samples, 6);
    assert.equal(report.evaluation.cohorts.warmReturning.samples, 6);
    assert.equal(report.evaluation.cohorts.warmFresh.workersQuota.avgReqPerClick, 2);
    assert.equal(report.evaluation.cohorts.warmReturning.workersQuota.avgReqPerClick, 1);
    assert.equal(report.evaluation.cohorts.warmReturning.workersQuota.avgDoCalls, 0);
    assert.equal(report.evaluation.summary.avgReqPerClick, 1.5);
    assert.equal(report.evaluation.summary.cacheHitRatePercent, 100);
    assert.equal(report.evaluation.verdict.allPassed, true);

    // Also verify --strict exits 1 when a gate fails (e.g., max-req-per-click=1 with avg 1.5)
    await assert.rejects(
      execFileAsync(process.execPath, [
        PROBE_SCRIPT,
        "--url",
        `http://127.0.0.1:${port}/c/demo`,
        "--warmup",
        "1",
        "--iterations",
        "4",
        "--max-req-per-click",
        "1",
        "--strict",
      ]),
      (err) => err?.code === 1 && /Click-Path Perf & Workers Quota Probe \(FAIL\)/.test(err.stdout || ""),
    );
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
