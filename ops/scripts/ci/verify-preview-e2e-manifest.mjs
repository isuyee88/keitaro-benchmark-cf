#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const REQUIRED_FILES = [
  "object-fields.spec.ts",
  "object-line.spec.ts",
  "parity/states.spec.ts",
  "parity/user-tasks.spec.ts",
];
const VISUAL_FILE = "parity/visual.spec.ts";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function collectFiles(suites) {
  return suites.flatMap((suite) => [
    ...(typeof suite.file === "string" ? [suite.file.replaceAll("\\", "/")] : []),
    ...collectFiles(suite.suites ?? []),
  ]);
}

export function validatePreviewManifest(report) {
  if (!Array.isArray(report?.suites)) throw new Error("Invalid Playwright reporter manifest: missing suites");
  const files = [...new Set(collectFiles(report.suites))].sort();
  const missing = REQUIRED_FILES.filter((file) => !files.includes(file));
  if (missing.length) throw new Error(`Preview E2E manifest is missing required suites: ${missing.join(", ")}`);
  if (files.includes(VISUAL_FILE)) throw new Error(`Preview E2E manifest must exclude ${VISUAL_FILE}`);
  return { files };
}

function parseReporterOutput(output) {
  const start = output.indexOf("{");
  if (start < 0) throw new Error("Playwright did not emit JSON reporter output");
  try {
    return JSON.parse(output.slice(start));
  } catch (error) {
    throw new Error(`Could not parse Playwright JSON reporter output: ${error.message}`, { cause: error });
  }
}

function main() {
  if (!process.env.PLAYWRIGHT_BASE_URL) {
    throw new Error("Set PLAYWRIGHT_BASE_URL to the Cloudflare Preview URL before validating its E2E manifest");
  }
  const cli = resolve(ROOT, "node_modules/playwright/cli.js");
  const result = spawnSync(process.execPath, [cli, "test", "--list", "--reporter=json"], {
    cwd: ROOT,
    encoding: "utf8",
    env: process.env,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`Playwright list exited ${result.status}: ${(result.stderr || result.stdout).trim()}`);
  }
  const { files } = validatePreviewManifest(parseReporterOutput(result.stdout));
  console.log(`Preview E2E manifest verified: ${files.length} spec files discovered.`);
  for (const file of files) console.log(`  ${file}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`[preview-e2e-manifest] ${error.message}`);
    process.exitCode = 1;
  }
}
