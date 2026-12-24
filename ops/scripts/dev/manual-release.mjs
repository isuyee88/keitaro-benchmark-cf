import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { ghApi } from "../ci/release-evidence.mjs";
import {
  BYPASS_STAGE_REASON,
  readLocalReleaseEvidence,
  localReleaseGatePasses,
  validBypassProof,
} from "./local-release-evidence.mjs";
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
const HASH = /^[a-f0-9]{64}$/;

function findMergedPull(pulls, sha) {
  return Array.isArray(pulls)
    ? pulls.find((entry) => entry?.merge_commit_sha === sha && typeof entry.merged_at === "string")
    : null;
}

function mergedPullFor(api, sha) {
  // Sort by updated desc so long-lived PRs (e.g. Dependabot) merged onto main stay in the first page,
  // and fall back to commit-associated pulls if the recent closed window misses the merge commit.
  const pulls = api(`repos/${REPO}/pulls?state=closed&base=main&sort=updated&direction=desc&per_page=30`);
  const pull = findMergedPull(pulls, sha) ?? findMergedPull(api(`repos/${REPO}/commits/${sha}/pulls?per_page=30`), sha);
  if (!pull?.head?.sha || !/^[a-f0-9]{40}$/i.test(pull.head.sha))
    throw new Error("Bypass release requires a merged PR with an exact head commit.");
  return pull;
}

export async function manualRelease({
  invoke = spawnSync,
  api = ghApi,
  evidence = readLocalReleaseEvidence,
  deploy = deployLocalRelease,
  id = randomUUID,
  bypass = false,
  buildArtifact,
  bypassReasons = [],
} = {}) {
  const readCheckout = () => {
    if (command(invoke, "git", ["status", "--porcelain", "--untracked-files=normal"]))
      throw new Error("Release blocked: commit or preserve worktree changes first.");
    return {
      sha: command(invoke, "git", ["rev-parse", "HEAD"]),
      tree: command(invoke, "git", ["rev-parse", "HEAD^{tree}"]),
    };
  };
  const assertRemoteMain = (sha) => {
    const main = api(`repos/${REPO}/git/ref/heads/main`);
    if (!SHA.test(sha) || main?.object?.sha !== sha)
      throw new Error("Release blocked: the clean local HEAD must equal the current remote main commit.");
  };
  const { sha, tree } = readCheckout();
  assertRemoteMain(sha);
  const reasons = Array.isArray(bypassReasons) ? bypassReasons : [];
  let proof;
  if (bypass) {
    const pull = mergedPullFor(api, sha);
    const head = pull.head.sha;
    const headCommit = api(`repos/${REPO}/git/commits/${head}`);
    const mergeCommit = api(`repos/${REPO}/git/commits/${sha}`);
    const headTree = headCommit?.tree?.sha;
    if (headCommit?.sha !== head || !SHA.test(headTree ?? ""))
      throw new Error("Bypass release requires the merged PR head commit and exact head tree.");
    if (mergeCommit?.sha !== sha || mergeCommit.tree?.sha !== tree)
      throw new Error("Bypass release main merge tree differs from the exact main tree.");
    const artifactSha256 = await buildArtifact?.();
    if (!HASH.test(artifactSha256 ?? "")) throw new Error("Bypass release requires the built artifact hash.");
    const rebuilt = readCheckout();
    if (rebuilt.sha !== sha || rebuilt.tree !== tree) throw new Error("Release checkout changed during build.");
    assertRemoteMain(sha);
    proof = {
      number: pull.number,
      evidenceMode: "bypass",
      bypassReasons: reasons,
      mainSha: sha,
      pr: { state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main", headRefOid: head },
      trees: { head: headTree, merge: tree },
      local: { sha: head, statuses: [] },
      build: { artifactSha256 },
      stage: { skipped: true, reason: BYPASS_STAGE_REASON },
      business: null,
      check: null,
      floorEvidenceSha256: null,
    };
    if (!validBypassProof(proof)) throw new Error("Bypass release evidence is not in the honest skipped-stage shape.");
  } else {
    proof = await evidence(REPO, sha, { api });
    if (!localReleaseGatePasses(proof, sha))
      throw new Error(
        "Release blocked: merged PR, exact local receipts, declared stage coverage and matching tree required.",
      );
    if (tree !== proof.trees.merge) throw new Error("Release checkout tree differs from the verified merged PR.");
  }
  const releaseId = id();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(releaseId))
    throw new Error("Invalid local release identity.");
  const identity = {
    sha,
    tree,
    prNumber: proof.number,
    releaseId,
    message: `commit=${sha} source=local pr=https://github.com/${REPO}/pull/${proof.number} release=${releaseId}`,
    ...(bypass ? { bypassReasons: reasons } : {}),
  };
  return deploy({ identity, proof }, { api, bypass });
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
