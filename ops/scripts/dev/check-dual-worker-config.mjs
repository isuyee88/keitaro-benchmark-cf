/**
 * Invariant gate for the dual-worker skeleton (`wrangler.jsonc` + `wrangler.admin.jsonc` + `src/index-admin.ts`).
 * Guards against accidental Cron double-runs, route overlap, Smart Placement drift, or DO leakage into Worker B.
 */
import fs from "node:fs";
import path from "node:path";

/** Strip // and block comments plus trailing commas so JSONC parses with JSON.parse. */
export function parseJsonc(raw) {
  let out = "";
  let inString = false;
  let escaped = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < raw.length && raw[i] !== "\n") i += 1;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) i += 1;
      i += 1;
      continue;
    }
    out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

/** Validate invariants between Worker A config, Worker B config, and Worker B entry source. */
export function checkDualWorkerInvariants({ workerA, workerB, adminEntrySource }) {
  const errors = [];
  if (workerB.placement?.mode !== "smart") {
    errors.push(`Worker B must set placement.mode="smart" (got ${JSON.stringify(workerB.placement ?? null)})`);
  }
  if (workerB.durable_objects?.bindings?.length) {
    errors.push("Worker B must not bind durable_objects");
  }
  const cronsA = new Set(workerA.triggers?.crons ?? []);
  const overlappingCrons = (workerB.triggers?.crons ?? []).filter((c) => cronsA.has(c));
  if (overlappingCrons.length > 0) {
    errors.push(`Overlapping triggers.crons between Worker A and B: ${overlappingCrons.join(", ")}`);
  }
  const routesA = new Set((workerA.routes ?? []).map((r) => (typeof r === "string" ? r : r.pattern)));
  const overlappingRoutes = (workerB.routes ?? [])
    .map((r) => (typeof r === "string" ? r : r.pattern))
    .filter((p) => routesA.has(p));
  if (overlappingRoutes.length > 0) {
    errors.push(`Overlapping routes between Worker A and B: ${overlappingRoutes.join(", ")}`);
  }
  if (/["']\.\.?\/durable\//.test(adminEntrySource) || /ipdb-snapshot/.test(adminEntrySource)) {
    errors.push("src/index-admin.ts must not import durable/ or ipdb-snapshot");
  }
  return { ok: errors.length === 0, errors };
}

function main() {
  const root = process.cwd();
  const workerA = parseJsonc(fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));
  const workerB = parseJsonc(fs.readFileSync(path.join(root, "wrangler.admin.jsonc"), "utf8"));
  const adminEntrySource = fs.readFileSync(path.join(root, "src/index-admin.ts"), "utf8");
  const result = checkDualWorkerInvariants({ workerA, workerB, adminEntrySource });
  if (!result.ok) {
    for (const err of result.errors) console.error(`[dual-worker-gate] FAIL: ${err}`);
    process.exit(1);
  }
  console.log("[dual-worker-gate] PASS: Worker B skeleton satisfies Smart Placement, zero-DO, and no-overlap rules");
}

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` ||
  process.argv[1]?.endsWith("check-dual-worker-config.mjs")
) {
  main();
}
