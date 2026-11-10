import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { ghApi, readReleaseEvidence } from "../ci/release-evidence.mjs";
import { mergeGatePasses } from "./preflight-evidence.mjs";

const REPO = "isuyee88/keitaro-benchmark-cf";
const SHA = /^[0-9a-f]{40}$/;

function command(invoke, program, args, { inherit = false } = {}) {
  const result = invoke(program, args, {
    encoding: "utf8",
    ...(inherit ? { stdio: "inherit" } : {}),
    shell: false,
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`${program} ${args.slice(0, 2).join(" ")} failed (exit ${result.status}).`);
  return String(result.stdout ?? "").trim();
}

/** Manual execution uses the same serialized CI deployment, verification and rollback implementation. */
export async function manualRelease({
  invoke = spawnSync,
  api = ghApi,
  evidence = readReleaseEvidence,
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  id = randomUUID,
} = {}) {
  if (command(invoke, "git", ["status", "--porcelain", "--untracked-files=normal"]))
    throw new Error("Release blocked: commit or preserve worktree changes first.");
  const sha = command(invoke, "git", ["rev-parse", "HEAD"]);
  const main = api(`repos/${REPO}/git/ref/heads/main`);
  if (!SHA.test(sha) || main?.object?.sha !== sha)
    throw new Error("Release blocked: the clean local HEAD must equal the current remote main commit.");
  const proof = evidence(REPO, sha);
  if (!mergeGatePasses(proof.pr, sha, proof.local, proof.trees))
    throw new Error("Release blocked: merged PR, exact-head preflight, CI and matching source tree required.");
  const dispatchId = id();
  if (!/^[0-9a-f-]{36}$/.test(dispatchId)) throw new Error("Invalid release dispatch identity.");
  command(invoke, "gh", [
    "workflow",
    "run",
    "deploy.yml",
    "--repo",
    REPO,
    "--ref",
    "main",
    "-f",
    `release_sha=${sha}`,
    "-f",
    `dispatch_id=${dispatchId}`,
  ]);
  // Never redispatch on a lookup timeout; a submitted job may already be changing production.
  for (let attempt = 0; attempt < 12; attempt++) {
    const payload = api(`repos/${REPO}/actions/workflows/deploy.yml/runs?event=workflow_dispatch&per_page=100`);
    if (!Array.isArray(payload?.workflow_runs)) throw new Error("Invalid deployment run lookup after dispatch.");
    const matching = payload.workflow_runs.filter((run) => run.display_title === `deploy ${sha} ${dispatchId}`);
    if (matching.length > 1) throw new Error("Ambiguous deployment run identity after dispatch.");
    if (matching.length === 1) {
      const run = matching[0];
      if (
        !Number.isSafeInteger(run.id) ||
        run.id <= 0 ||
        run.event !== "workflow_dispatch" ||
        run.head_sha !== sha ||
        run.path !== ".github/workflows/deploy.yml" ||
        run.repository?.full_name !== REPO
      )
        throw new Error("Deployment run identity differs from the requested release; inspect GitHub before retrying.");
      command(invoke, "gh", ["run", "watch", String(run.id), "--repo", REPO, "--exit-status"], { inherit: true });
      return { sha, runId: run.id, url: `https://github.com/${REPO}/actions/runs/${run.id}` };
    }
    if (attempt < 11) await sleep(5000);
  }
  throw new Error(`Deployment submitted (${dispatchId}) but run lookup timed out; inspect GitHub before retrying.`);
}

export function validateDispatch(env = process.env) {
  if (env.GITHUB_EVENT_NAME !== "workflow_dispatch") return;
  if (
    env.GITHUB_REF !== "refs/heads/main" ||
    !SHA.test(env.DISPATCH_RELEASE_SHA ?? "") ||
    env.DISPATCH_RELEASE_SHA !== env.GITHUB_SHA
  )
    throw new Error("Release blocked: manual dispatch must use main and its exact current commit.");
}

/** Both staging and prod address the same production database. Mock evidence is never accepted here. */
export function guardedMigration(target, { env = process.env, runNode, runWrangler }) {
  if (!["preview", "staging", "prod"].includes(target)) throw new Error("Unknown migration target.");
  if (target === "preview") {
    return runWrangler([
      "d1",
      "migrations",
      "apply",
      "--remote",
      "PREVIEW_DB",
      "--config",
      "wrangler.preview-migrations.jsonc",
    ]);
  }
  if (Object.hasOwn(env, "EOG_MOCK_APPLIED")) throw new Error("Production migration refuses mock guard evidence.");
  runNode(["ops/scripts/dev/expand-only-guard.mjs"]);
  return runWrangler(["d1", "migrations", "apply", "--remote", "keitaro-benchmark-db"]);
}
