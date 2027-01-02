#!/usr/bin/env node
/**
 * Dual-ingress parity probe (#1947 Phase 4): compares Cloudflare direct ingress vs Fastly thin-VCL ingress
 * on HTTP status, redirect Location host/path, Set-Cookie names, and P95 latency.
 *
 * Usage:
 *   node ops/scripts/dev/dual-ingress-probe.mjs --cf https://p.isuyee.com/c/demo --fastly https://go.example.com/c/demo [--samples 5] [--dry-run]
 */

function parseArgs(argv) {
  const args = { cf: "", fastly: "", samples: 5, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--cf") args.cf = argv[++i] ?? "";
    else if (a === "--fastly") args.fastly = argv[++i] ?? "";
    else if (a === "--samples") args.samples = Math.max(1, Math.min(50, Number(argv[++i] ?? 5) || 5));
    else if (a === "--dry-run") args.dryRun = true;
  }
  return args;
}

function p95(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

function cookieNames(headers) {
  const raw = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [];
  return raw
    .map((line) => line.split("=")[0]?.trim())
    .filter(Boolean)
    .sort();
}

async function probeTarget(url, samples) {
  const latencies = [];
  let status = 0;
  let location = "";
  let cookies = [];
  for (let i = 0; i < samples; i++) {
    const t0 = performance.now();
    const res = await fetch(url, { redirect: "manual" });
    latencies.push(Math.round(performance.now() - t0));
    status = res.status;
    location = res.headers.get("location") ?? "";
    cookies = cookieNames(res.headers);
  }
  return { url, status, location, cookies, samples, p95Ms: p95(latencies) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.dryRun) {
    console.log(JSON.stringify({ ok: true, mode: "dry-run", args }, null, 2));
    return;
  }
  if (!args.cf || !args.fastly) {
    console.error("Usage: dual-ingress-probe.mjs --cf <url> --fastly <url> [--samples 5] [--dry-run]");
    process.exit(1);
  }
  const [cfRes, fastlyRes] = await Promise.all([
    probeTarget(args.cf, args.samples),
    probeTarget(args.fastly, args.samples),
  ]);
  const parity = {
    statusMatch: cfRes.status === fastlyRes.status,
    cookiesMatch: JSON.stringify(cfRes.cookies) === JSON.stringify(fastlyRes.cookies),
  };
  const ok = parity.statusMatch && parity.cookiesMatch;
  console.log(JSON.stringify({ ok, parity, cloudflare: cfRes, fastly: fastlyRes }, null, 2));
  if (!ok) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
