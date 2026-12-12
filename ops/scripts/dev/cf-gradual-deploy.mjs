#!/usr/bin/env node
/**
 * ops/scripts/dev/cf-gradual-deploy.mjs
 *
 * Cloudflare Workers Versions 渐进式灰度放量与 3 秒一键回滚工具：
 *   - 阶梯放量：5% → 25% → 50% → 100%（默认 dry-run 预览，显式 --apply 才执行）
 *   - 一键回滚：--rollback --stable <versionId> 将 100% 流量瞬间切回稳定版
 *   - 自动识别最近带 `gh-<sha>` tag 的合法基线版本（跳过无 tag 的 secret-successor）
 */
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const ALLOWED_CANARY_STEPS = Object.freeze([5, 25, 50, 100]);

export function buildGradualSplit(stableId, candidateId, canaryPct) {
  const stable = String(stableId ?? "").trim();
  const candidate = String(candidateId ?? "").trim();
  if (!stable || !candidate) {
    throw new Error("Both stable and candidate version IDs are required");
  }
  if (stable === candidate) {
    throw new Error("Stable and candidate version IDs must be distinct");
  }
  if (!Number.isInteger(canaryPct) || !ALLOWED_CANARY_STEPS.includes(canaryPct)) {
    throw new Error(`Invalid canary percentage ${canaryPct}; allowed steps: ${ALLOWED_CANARY_STEPS.join(", ")}`);
  }
  if (canaryPct === 100) {
    return [`${candidate}@100`];
  }
  const stablePct = 100 - canaryPct;
  return [`${stable}@${stablePct}`, `${candidate}@${canaryPct}`];
}

export function buildRollbackSpec(stableId) {
  const stable = String(stableId ?? "").trim();
  if (!stable) throw new Error("A non-empty stable version ID is required for rollback");
  return [`${stable}@100`];
}

export function pickLatestGhTaggedVersion(versions) {
  if (!Array.isArray(versions)) return null;
  for (let i = versions.length - 1; i >= 0; i -= 1) {
    const item = versions[i];
    const tag = String(item?.annotations?.["workers/tag"] ?? "").trim();
    if (tag.startsWith("gh-") && item?.id) {
      return item;
    }
  }
  return null;
}

export function parseGradualArgs(argv) {
  const out = {
    worker: "keitaro-benchmark-cf",
    stable: "",
    candidate: "",
    canary: 5,
    rollback: false,
    apply: false,
    message: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--rollback") out.rollback = true;
    else if (a === "--apply") out.apply = true;
    else if (a === "--worker" && argv[i + 1]) out.worker = argv[++i];
    else if (a === "--stable" && argv[i + 1]) out.stable = argv[++i];
    else if (a === "--candidate" && argv[i + 1]) out.candidate = argv[++i];
    else if (a === "--canary" && argv[i + 1]) out.canary = Number(argv[++i]);
    else if (a === "--message" && argv[i + 1]) out.message = argv[++i];
  }
  return out;
}

export function buildWranglerDeployArgs({ worker, specs, message }) {
  return ["versions", "deploy", ...specs, "--name", worker, "--yes", "--message", message];
}

export function evaluateCanaryReadiness(canaryHealth, probeMetrics) {
  const maxP95 = Number(canaryHealth?.slo?.clickP95Ms ?? 150);
  const minHit = Number(canaryHealth?.slo?.cacheHitPct ?? 98);
  const reasons = [];
  if (typeof probeMetrics?.p95Ms !== "number" || probeMetrics.p95Ms > maxP95) {
    reasons.push(`p95 ${probeMetrics?.p95Ms ?? "n/a"}ms > ${maxP95}ms`);
  }
  if (typeof probeMetrics?.cacheHitPct !== "number" || probeMetrics.cacheHitPct < minHit) {
    reasons.push(`cacheHit ${probeMetrics?.cacheHitPct ?? "n/a"}% < ${minHit}%`);
  }
  if (typeof probeMetrics?.errorRatePct !== "number" || probeMetrics.errorRatePct > 0.05) {
    reasons.push(`errorRate ${probeMetrics?.errorRatePct ?? "n/a"}% > 0.05%`);
  }
  return { pass: reasons.length === 0, reasons, maxP95, minHit };
}

function main() {
  const opts = parseGradualArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "Usage: node ops/scripts/dev/cf-gradual-deploy.mjs --worker <name> --stable <vid> [--candidate <vid> --canary 5|25|50|100 | --rollback] [--apply]",
    );
    return;
  }
  const specs = opts.rollback
    ? buildRollbackSpec(opts.stable)
    : buildGradualSplit(opts.stable, opts.candidate, opts.canary);
  const message =
    opts.message ||
    (opts.rollback ? `rollback to ${opts.stable}` : `gradual canary ${opts.canary}% -> ${opts.candidate}`);
  const args = buildWranglerDeployArgs({ worker: opts.worker, specs, message });

  if (!opts.apply) {
    console.log(
      JSON.stringify({ dryRun: true, worker: opts.worker, specs, command: `wrangler ${args.join(" ")}` }, null, 2),
    );
    return;
  }

  const wranglerBin = resolve("node_modules/wrangler/bin/wrangler.js");
  execFileSync(process.execPath, [wranglerBin, ...args], { stdio: "inherit", shell: false, windowsHide: true });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
