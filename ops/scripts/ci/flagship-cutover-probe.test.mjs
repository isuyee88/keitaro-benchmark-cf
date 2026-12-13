import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  DEFAULT_PROBE_OPTIONS,
  evaluateFlagSourceCohort,
  formatFlagSourceReport,
  parseKernelFlagsSpan,
  parseProbeArgs,
  runFlagshipProbe,
} from "./flagship-cutover-probe.mjs";

const execFileAsync = promisify(execFile);
const PROBE_SCRIPT = resolve("ops/scripts/ci/flagship-cutover-probe.mjs");

test("DEFAULT_PROBE_OPTIONS targets Campaign 59 and expects flagship at 100%", () => {
  assert.equal(DEFAULT_PROBE_OPTIONS.url, "https://p.isuyee.com/c/59");
  assert.equal(DEFAULT_PROBE_OPTIONS.expectFlagSource, "flagship");
  assert.equal(DEFAULT_PROBE_OPTIONS.minPct, 100);
});

test("parseKernelFlagsSpan extracts bundle/flag source from the canary span", () => {
  assert.deepEqual(parseKernelFlagsSpan("kernel:canary:kv:flagship;dur=0"), {
    bundleSource: "kv",
    flagSource: "flagship",
    durMs: 0,
  });
  assert.deepEqual(parseKernelFlagsSpan("cfg;dur=3, kernel:canary:compiled:fallback;dur=1, unique;dur=2"), {
    bundleSource: "compiled",
    flagSource: "fallback",
    durMs: 1,
  });
  assert.deepEqual(parseKernelFlagsSpan("kernel:canary:kv"), {
    bundleSource: "kv",
    flagSource: null,
    durMs: null,
  });
  assert.deepEqual(parseKernelFlagsSpan(""), { bundleSource: null, flagSource: null, durMs: null });
  assert.deepEqual(parseKernelFlagsSpan(null), { bundleSource: null, flagSource: null, durMs: null });
});

test("parseKernelFlagsSpan ignores non-canary and malformed spans", () => {
  assert.deepEqual(parseKernelFlagsSpan("kernel:shadow:kv;dur=1, cfg;dur=2"), {
    bundleSource: null,
    flagSource: null,
    durMs: null,
  });
  assert.deepEqual(parseKernelFlagsSpan("kernel:canary:unknown-source"), {
    bundleSource: null,
    flagSource: null,
    durMs: null,
  });
});

test("parseProbeArgs parses defaults and custom flags, rejecting invalid input", () => {
  assert.deepEqual(parseProbeArgs([]), DEFAULT_PROBE_OPTIONS);
  const custom = parseProbeArgs([
    "--url",
    "http://127.0.0.1:1/c/59",
    "--samples",
    "5",
    "--expect-flag-source",
    "fallback",
    "--min-pct",
    "50",
    "--timeout-ms",
    "2000",
    "--json-out",
    "tmp/out.json",
  ]);
  assert.equal(custom.samples, 5);
  assert.equal(custom.expectFlagSource, "fallback");
  assert.equal(custom.minPct, 50);
  assert.throws(() => parseProbeArgs(["--samples", "0"]), /positive integer/);
  assert.throws(() => parseProbeArgs(["--expect-flag-source", "env"]), /must be one of/);
  assert.throws(() => parseProbeArgs(["--min-pct", "101"]), /between 0 and 100/);
  assert.throws(() => parseProbeArgs(["--nope"]), /unknown argument/);
  assert.throws(() => parseProbeArgs(["--url"]), /missing value/);
});

test("evaluateFlagSourceCohort passes only when every sample reports the expected source", () => {
  const flagshipSamples = Array.from({ length: 4 }, () => ({
    kernel: { bundleSource: "kv", flagSource: "flagship", durMs: 0 },
  }));
  const pass = evaluateFlagSourceCohort(flagshipSamples);
  assert.equal(pass.pass, true);
  assert.equal(pass.observedPct, 100);
  assert.deepEqual(pass.bundleCounts, { memo: 0, kv: 4, compiled: 0 });

  const mixed = [...flagshipSamples, { kernel: { bundleSource: "kv", flagSource: "fallback" } }];
  const fail = evaluateFlagSourceCohort(mixed);
  assert.equal(fail.pass, false);
  assert.equal(fail.observedPct, 80);

  const withMinPct = evaluateFlagSourceCohort(mixed, { minPct: 80 });
  assert.equal(withMinPct.pass, true);

  const missing = [{ kernel: null }, { kernel: { bundleSource: "kv", flagSource: null } }];
  const missingEval = evaluateFlagSourceCohort(missing);
  assert.equal(missingEval.pass, false);
  assert.equal(missingEval.missingSpanSamples, 2);

  const empty = evaluateFlagSourceCohort([]);
  assert.equal(empty.pass, false);
  assert.equal(empty.observedPct, 0);
});

test("runFlagshipProbe reads Server-Timing through a local HTTP stub and writes JSON evidence", async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(302, {
      location: "https://merchant.example/offer",
      "server-timing": "cfg;dur=2, kernel:canary:kv:flagship;dur=0",
    });
    res.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/c/59`;
  const dir = mkdtempSync(join(tmpdir(), "flagship-probe-"));
  try {
    const jsonOut = join(dir, "probe.json");
    const result = await runFlagshipProbe({ ...DEFAULT_PROBE_OPTIONS, url, samples: 3, jsonOut }, fetch);
    assert.equal(result.evaluation.samples, 3);
    assert.equal(result.evaluation.observedPct, 100);
    assert.equal(result.evaluation.pass, true);
    assert.match(formatFlagSourceReport(result), /PASS/);

    const { stdout } = await execFileAsync(process.execPath, [
      PROBE_SCRIPT,
      "--url",
      url,
      "--samples",
      "2",
      "--json-out",
      jsonOut,
    ]);
    assert.match(stdout, /verdict: \*\*PASS\*\*/);
    const evidence = JSON.parse(readFileSync(jsonOut, "utf8"));
    assert.equal(evidence.evaluation.expectedCount, 2);
    assert.equal(evidence.evaluation.counts.flagship, 2);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI exits 1 when the live flag source falls back unexpectedly", async () => {
  const server = http.createServer((req, res) => {
    res.writeHead(302, {
      location: "https://merchant.example/offer",
      "server-timing": "kernel:canary:kv:fallback;dur=0",
    });
    res.end();
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address();
  const url = `http://127.0.0.1:${port}/c/59`;
  try {
    await assert.rejects(
      execFileAsync(process.execPath, [PROBE_SCRIPT, "--url", url, "--samples", "1"]),
      (error) => error.code === 1,
    );
  } finally {
    server.close();
  }
});
