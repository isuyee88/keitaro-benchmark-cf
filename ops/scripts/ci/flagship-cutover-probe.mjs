#!/usr/bin/env node
// ops/scripts/ci/flagship-cutover-probe.mjs
// Scriptable verification for the A8 Flagship (`cf-track`) cutover:
// prove which flag source actually served the click hot path by reading
// `Server-Timing: kernel:canary:<bundleSource>:<flagSource>` from live /c/<campaignId>.
//
// Why: Flagship is a zero-deploy switch; after wiring `env.FLAGS` the only way to
// assert "the switch is live, not silently on fallback" is the emitted flagSource.
// Billing/latency claims are NOT this probe's job (see perf-quota-probe.mjs).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_PROBE_OPTIONS = Object.freeze({
  url: "https://p.isuyee.com/c/59",
  samples: 20,
  expectFlagSource: "flagship",
  minPct: 100,
  timeoutMs: 10_000,
  jsonOut: null,
});

export const VALID_FLAG_SOURCES = Object.freeze(["flagship", "fallback"]);
export const VALID_BUNDLE_SOURCES = Object.freeze(["memo", "kv", "compiled"]);

/** Parse one Server-Timing header into the kernel canary span parts (last occurrence wins). */
export function parseKernelFlagsSpan(header) {
  const empty = { bundleSource: null, flagSource: null, durMs: null };
  if (typeof header !== "string" || header.trim() === "") return empty;
  for (const part of header.split(",")) {
    const trimmed = part.trim();
    const match = /^kernel:([a-z0-9_-]+)(?::([a-z0-9_-]+))?(?::([a-z0-9_-]+))?(?:;dur=([0-9.]+))?$/i.exec(trimmed);
    if (!match) continue;
    const [, span, a, b, dur] = match;
    if (span !== "canary") continue;
    return {
      bundleSource: a && VALID_BUNDLE_SOURCES.includes(a) ? a : null,
      flagSource: b && VALID_FLAG_SOURCES.includes(b) ? b : null,
      durMs: dur === undefined ? null : Number(dur),
    };
  }
  return empty;
}

/** Summarize flagSources across samples; assert the configured expectation. */
export function evaluateFlagSourceCohort(samples, options = {}) {
  const opts = { ...DEFAULT_PROBE_OPTIONS, ...options };
  const total = samples.length;
  const counts = Object.fromEntries(VALID_FLAG_SOURCES.map((source) => [source, 0]));
  const bundleCounts = Object.fromEntries(VALID_BUNDLE_SOURCES.map((source) => [source, 0]));
  let missing = 0;

  for (const sample of samples) {
    const span = sample?.kernel ?? sample?.timing ?? null;
    if (!span?.flagSource) {
      missing += 1;
      continue;
    }
    counts[span.flagSource] = (counts[span.flagSource] ?? 0) + 1;
    if (span.bundleSource) bundleCounts[span.bundleSource] = (bundleCounts[span.bundleSource] ?? 0) + 1;
  }

  const expected = counts[opts.expectFlagSource] ?? 0;
  const observedPct = total === 0 ? 0 : Number(((expected / total) * 100).toFixed(2));
  const pass = total > 0 && missing === 0 && observedPct >= opts.minPct;

  return {
    samples: total,
    missingSpanSamples: missing,
    counts,
    bundleCounts,
    expectFlagSource: opts.expectFlagSource,
    expectedCount: expected,
    observedPct,
    minPct: opts.minPct,
    pass,
  };
}

export function parseProbeArgs(argv) {
  const options = { ...DEFAULT_PROBE_OPTIONS };
  const args = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    const next = () => {
      i += 1;
      if (i >= args.length) throw new Error(`missing value for ${arg}`);
      return args[i];
    };
    switch (arg) {
      case "--url":
        options.url = next();
        break;
      case "--samples":
        options.samples = Number(next());
        break;
      case "--expect-flag-source":
        options.expectFlagSource = next();
        break;
      case "--min-pct":
        options.minPct = Number(next());
        break;
      case "--timeout-ms":
        options.timeoutMs = Number(next());
        break;
      case "--json-out":
        options.jsonOut = next();
        break;
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }
  if (!Number.isInteger(options.samples) || options.samples < 1) {
    throw new Error("--samples must be a positive integer");
  }
  if (!VALID_FLAG_SOURCES.includes(options.expectFlagSource)) {
    throw new Error(`--expect-flag-source must be one of ${VALID_FLAG_SOURCES.join(",")}`);
  }
  if (!(options.minPct >= 0 && options.minPct <= 100)) throw new Error("--min-pct must be between 0 and 100");
  return options;
}

export async function runFlagshipProbe(options, fetchImpl = fetch) {
  const samples = [];
  for (let i = 0; i < options.samples; i += 1) {
    const started = Date.now();
    try {
      const response = await fetchImpl(options.url, {
        redirect: "manual",
        headers: { "cache-control": "no-cache" },
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      const header = response.headers.get("server-timing");
      samples.push({
        status: response.status,
        durationMs: Date.now() - started,
        kernel: parseKernelFlagsSpan(header),
        serverTiming: header,
      });
      // Drain the body so the connection can be reused, but never buffer content.
      await response.arrayBuffer().catch(() => undefined);
    } catch (error) {
      samples.push({
        status: 0,
        durationMs: Date.now() - started,
        kernel: null,
        error: String(error?.message ?? error),
      });
    }
  }
  return { options, samples, evaluation: evaluateFlagSourceCohort(samples, options) };
}

export function formatFlagSourceReport(result) {
  const { evaluation, options } = result;
  const lines = [
    `# Flagship cutover probe — ${options.url}`,
    "",
    `- samples: **${evaluation.samples}**`,
    `- expected flag source: \`${evaluation.expectFlagSource}\` >= ${evaluation.minPct}%`,
    `- observed: \`${evaluation.observedPct}%\` (flagship=${evaluation.counts.flagship}, fallback=${evaluation.counts.fallback}, missing-span=${evaluation.missingSpanSamples})`,
    `- bundle sources: ${
      Object.entries(evaluation.bundleCounts)
        .filter(([, count]) => count > 0)
        .map(([source, count]) => `${source}=${count}`)
        .join(", ") || "none"
    }`,
    `- verdict: **${evaluation.pass ? "PASS" : "FAIL"}**`,
  ];
  return `${lines.join("\n")}\n`;
}

async function main(argv) {
  const options = parseProbeArgs(argv);
  const result = await runFlagshipProbe(options);
  const report = formatFlagSourceReport(result);
  if (options.jsonOut) {
    mkdirSync(dirname(resolve(options.jsonOut)), { recursive: true });
    writeFileSync(resolve(options.jsonOut), `${JSON.stringify({ ...result, report }, null, 2)}\n`, "utf8");
  }
  process.stdout.write(report);
  if (!result.evaluation.pass) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`[flagship-cutover-probe] ${error?.message ?? error}\n`);
    process.exit(2);
  }
}
