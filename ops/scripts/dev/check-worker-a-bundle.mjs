// check-worker-a-bundle.mjs —— Step 5 Worker A Bundle 防回流门禁。
//
// 断言 Worker A（keitaro-benchmark-cf，高频数据面）的 esbuild metafile 或 source map（index.js.map）：
//   1. 不包含 zod、ua-parser-js、src/modules/networks、src/routes/report、src/cron.ts；
//   2. 当传入 --max-kib <N> 或设置 WORKER_A_MAX_BUNDLE_KIB 时，产物字节数不超过上限。
//
// 用法：
//   node ops/scripts/dev/check-worker-a-bundle.mjs --metafile path/to/metafile.json [--max-kib 1800]
//   node ops/scripts/dev/check-worker-a-bundle.mjs --sourcemap path/to/index.js.map [--bundle path/to/index.js --max-kib 1800]
import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";

export const FORBIDDEN_WORKER_A_PATTERNS = [
  { id: "zod", re: /(?:^|\/)node_modules\/zod(?:\/|$)/, label: "zod" },
  { id: "ua-parser-js", re: /(?:^|\/)node_modules\/ua-parser-js(?:\/|$)/, label: "ua-parser-js" },
  { id: "networks", re: /(?:^|\/)src\/modules\/networks(?:\/|$)/, label: "src/modules/networks" },
  { id: "report", re: /(?:^|\/)src\/routes\/report(?:\.[cm]?[jt]s|\/|$|-)/, label: "src/routes/report" },
  { id: "cron", re: /(?:^|\/)src\/cron(?:\.[cm]?[jt]s|\/|$)/, label: "src/cron" },
  {
    id: "ipdb-builder",
    re: /(?:^|\/)src\/(?:lib\/(?:ip-dbs|ip-reputation-build)|routes\/ip-dbs)\.[cm]?[jt]s$/,
    label: "IPDB raw fetcher/builder",
  },
  { id: "admin-routes", re: /(?:^|\/)src\/routes\/admin(?:\.[cm]?[jt]s|\/|$|-)/, label: "src/routes/admin" },
];

function normalizeInputPath(raw) {
  let path = String(raw || "")
    .replaceAll("\\", "/")
    .trim();
  while (path.startsWith("../") || path.startsWith("./")) {
    path = path.replace(/^\.\.?\//, "");
  }
  return path.replace(/^\/+/, "");
}

export function extractInputsFromMetafile(metafile) {
  if (!metafile || typeof metafile !== "object") {
    throw new Error("Invalid metafile JSON: expected object");
  }
  const inputs = metafile.inputs && typeof metafile.inputs === "object" ? Object.keys(metafile.inputs) : [];
  let totalBytes = 0;
  if (metafile.outputs && typeof metafile.outputs === "object") {
    for (const out of Object.values(metafile.outputs)) {
      if (out && typeof out.bytes === "number" && Number.isFinite(out.bytes)) {
        totalBytes += out.bytes;
      }
    }
  }
  return { inputs: inputs.map(normalizeInputPath), totalBytes };
}

export function extractInputsFromSourceMap(sourceMap) {
  if (!sourceMap || typeof sourceMap !== "object" || !Array.isArray(sourceMap.sources)) {
    throw new Error("Invalid source map JSON: expected sources array");
  }
  return sourceMap.sources.map(normalizeInputPath);
}

export function auditWorkerABundle({ inputs, totalBytes = 0, maxKib = 0 }) {
  const normalized = inputs.map(normalizeInputPath);
  const violations = [];

  for (const rule of FORBIDDEN_WORKER_A_PATTERNS) {
    const matched = normalized.filter((entry) => rule.re.test(entry));
    if (matched.length > 0) {
      violations.push({
        rule: rule.id,
        label: rule.label,
        count: matched.length,
        samples: matched.slice(0, 5),
      });
    }
  }

  const sizeKib = totalBytes > 0 ? totalBytes / 1024 : 0;
  const sizeExceeded = maxKib > 0 && totalBytes > maxKib * 1024;
  if (sizeExceeded) {
    violations.push({
      rule: "max-kib",
      label: `bundle size (${sizeKib.toFixed(1)} KiB > ${maxKib} KiB)`,
      count: 1,
      samples: [`${totalBytes} bytes`],
    });
  }

  return {
    ok: violations.length === 0,
    inputCount: normalized.length,
    totalBytes,
    sizeKib: Number(sizeKib.toFixed(2)),
    maxKib,
    violations,
  };
}

function parseCliArgs(argv) {
  const opts = { entry: "", metafile: "", sourcemap: "", bundle: "", maxKib: 0, json: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--entry") opts.entry = argv[++i] ?? "";
    else if (arg === "--metafile") opts.metafile = argv[++i] ?? "";
    else if (arg === "--sourcemap") opts.sourcemap = argv[++i] ?? "";
    else if (arg === "--bundle") opts.bundle = argv[++i] ?? "";
    else if (arg === "--max-kib") opts.maxKib = Number(argv[++i] ?? "0");
    else if (arg === "--json") opts.json = true;
  }
  if (!opts.maxKib && process.env.WORKER_A_MAX_BUNDLE_KIB) {
    opts.maxKib = Number(process.env.WORKER_A_MAX_BUNDLE_KIB);
  }
  return opts;
}

async function bundleEntryInMemory(entry) {
  const esbuild = await import("esbuild");
  const result = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    minify: true,
    write: false,
    metafile: true,
    format: "esm",
    target: "es2022",
    external: ["cloudflare:workers", "node:*"],
  });
  return extractInputsFromMetafile(result.metafile);
}

async function runCli() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.entry && !opts.metafile && !opts.sourcemap) {
    console.error(
      "Usage: node ops/scripts/dev/check-worker-a-bundle.mjs --entry <file> | --metafile <file> | --sourcemap <file>",
    );
    process.exit(1);
  }

  let inputs;
  let totalBytes = 0;
  if (opts.entry) {
    const extracted = await bundleEntryInMemory(opts.entry);
    inputs = extracted.inputs;
    totalBytes = extracted.totalBytes;
  } else if (opts.metafile) {
    const parsed = JSON.parse(readFileSync(opts.metafile, "utf8"));
    const extracted = extractInputsFromMetafile(parsed);
    inputs = extracted.inputs;
    totalBytes = extracted.totalBytes;
  } else {
    const parsed = JSON.parse(readFileSync(opts.sourcemap, "utf8"));
    inputs = extractInputsFromSourceMap(parsed);
  }
  if (opts.bundle) {
    totalBytes = statSync(opts.bundle).size;
  }

  const report = auditWorkerABundle({ inputs, totalBytes, maxKib: opts.maxKib });
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const sizeLabel = report.totalBytes > 0 ? ` size=${report.sizeKib.toFixed(1)}KiB` : "";
    console.log(
      `[worker-a-bundle] inputs=${report.inputCount}${sizeLabel} violations=${report.violations.length} -> ${report.ok ? "PASS" : "FAIL"}`,
    );
    for (const v of report.violations) {
      console.error(`  - ${v.label} (${v.count}): ${v.samples.join(", ")}`);
    }
  }
  if (!report.ok) process.exit(1);
}

if (process.argv[1] && basename(process.argv[1]) === "check-worker-a-bundle.mjs") {
  void runCli();
}
