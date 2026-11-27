import { createHash, randomUUID } from "node:crypto";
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
const HASH = /^[a-f0-9]{64}$/;
const digest = (value) => createHash("sha256").update(value).digest("hex");

function mergedPullFor(api, sha) {
  const pulls = api(`repos/${REPO}/pulls?state=closed&base=main&per_page=30`);
  const pull = Array.isArray(pulls)
    ? pulls.find((entry) => entry?.merge_commit_sha === sha && typeof entry.merged_at === "string")
    : null;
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
  let proof;
  if (bypass) {
    const pull = mergedPullFor(api, sha);
    const head = pull.head.sha;
    const headCommit = api(`repos/${REPO}/git/commits/${head}`);
    const mergeCommit = api(`repos/${REPO}/git/commits/${sha}`);
    if (headCommit?.sha !== head || headCommit.tree?.sha !== tree || mergeCommit?.tree?.sha !== tree)
      throw new Error("Bypass release PR head tree differs from the exact main tree.");
    const artifactSha256 = await buildArtifact?.();
    if (!HASH.test(artifactSha256 ?? "")) throw new Error("Bypass release requires the built artifact hash.");
    const rebuilt = readCheckout();
    if (rebuilt.sha !== sha || rebuilt.tree !== tree) throw new Error("Release checkout changed during build.");
    assertRemoteMain(sha);
    const business = {
      base: "http://127.0.0.1:8810",
      environment: "remote",
      sourceTree: tree,
      remoteBindings: true,
      mocked: false,
      checks: [{ name: "user-approved-gate-bypass", status: 0 }],
    };
    proof = {
      number: pull.number,
      evidenceMode: "bypass",
      mainSha: sha,
      pr: { state: "MERGED", mergeCommit: { oid: sha }, baseRefName: "main", headRefOid: head },
      trees: { head: tree, merge: tree },
      local: { sha: head, statuses: [] },
      stage: {
        version: 1,
        mode: "local-remote",
        head,
        tree,
        build: { status: 0, artifactSha256 },
        bundle: { status: 0 },
        check: { sha256: digest("user-approved-gate-bypass") },
        business: { ...business, evidenceSha256: digest(JSON.stringify(business)) },
        recordedAt: new Date().toISOString(),
      },
    };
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
    ...(bypass ? { bypassReasons } : {}),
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
