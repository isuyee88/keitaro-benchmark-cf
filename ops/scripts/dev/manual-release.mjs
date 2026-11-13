import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { ghApi } from "../ci/release-evidence.mjs";
import { readLocalReleaseEvidence, localReleaseGatePasses } from "./local-release-evidence.mjs";
import { deployLocalRelease } from "./local-deploy.mjs";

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

/** Local release is a separate explicit mode; it never creates or impersonates Actions evidence. */
export async function manualRelease({
  invoke = spawnSync,
  api = ghApi,
  evidence = readLocalReleaseEvidence,
  deploy = deployLocalRelease,
  id = randomUUID,
} = {}) {
  if (command(invoke, "git", ["status", "--porcelain", "--untracked-files=normal"]))
    throw new Error("Release blocked: commit or preserve worktree changes first.");
  const sha = command(invoke, "git", ["rev-parse", "HEAD"]);
  const main = api(`repos/${REPO}/git/ref/heads/main`);
  if (!SHA.test(sha) || main?.object?.sha !== sha)
    throw new Error("Release blocked: the clean local HEAD must equal the current remote main commit.");
  const proof = await evidence(REPO, sha, { api });
  if (!localReleaseGatePasses(proof, sha))
    throw new Error(
      "Release blocked: merged PR, exact local receipts, real remote business checks and matching tree required.",
    );
  const tree = command(invoke, "git", ["rev-parse", "HEAD^{tree}"]);
  if (tree !== proof.trees.merge) throw new Error("Release checkout tree differs from the verified merged PR.");
  const releaseId = id();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(releaseId))
    throw new Error("Invalid local release identity.");
  const identity = {
    sha,
    tree,
    prNumber: proof.number,
    releaseId,
    message: `commit=${sha} source=local pr=https://github.com/${REPO}/pull/${proof.number} release=${releaseId}`,
  };
  return deploy({ identity, proof }, { api });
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
