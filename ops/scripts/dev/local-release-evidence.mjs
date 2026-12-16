import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ghApi, readMergedPull } from "../ci/release-evidence.mjs";
import { localStatusPasses, validReceipt } from "./preflight-evidence.mjs";
import { validFixtureStage, fixtureArchiveMatches, verifyFixtureGitInputs } from "./fixture-stage-evidence.mjs";

import { BOT_PREVIEW_CHECK, BOT_PREVIEW_MODE, verifyPreviewReleaseArchive } from "./remote-preview-stage.mjs";

const SHA = /^[0-9a-f]{40}$/;
const HASH = /^[0-9a-f]{64}$/;
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/;
const blocked = (reason) => {
  throw new Error("Release blocked: " + reason);
};
const validRepository = (repo) => typeof repo === "string" && REPO.test(repo);
const exactKeys = (value, expected) =>
  Object.keys(value ?? {})
    .sort()
    .join(",") === expected;

/** Bypass evidence is explicit about what was skipped; it never carries a pass-shaped stage. */
export const BYPASS_STAGE_REASON = "explicit --bypass; preflight/stage/reader-floor evidence gates skipped";

/**
 * Honest bypass proof: only facts the bypass path actually verified (merged PR, exact merge tree,
 * real built artifact) plus explicit skip markers. Legacy pass-shaped bypass records are rejected.
 */
export function validBypassProof(proof) {
  const stage = proof?.stage;
  return Boolean(
    exactKeys(
      proof,
      "build,business,bypassReasons,check,evidenceMode,floorEvidenceSha256,local,mainSha,number,pr,stage,trees",
    ) &&
    Number.isSafeInteger(proof.number) &&
    proof.number > 0 &&
    proof.evidenceMode === "bypass" &&
    Array.isArray(proof.bypassReasons) &&
    proof.bypassReasons.every((reason) => typeof reason === "string") &&
    SHA.test(proof.mainSha ?? "") &&
    exactKeys(proof.pr, "baseRefName,headRefOid,mergeCommit,state") &&
    proof.pr.state === "MERGED" &&
    proof.pr.mergeCommit?.oid === proof.mainSha &&
    exactKeys(proof.pr.mergeCommit, "oid") &&
    proof.pr.baseRefName === "main" &&
    SHA.test(proof.pr.headRefOid ?? "") &&
    exactKeys(proof.trees, "head,merge") &&
    SHA.test(proof.trees.head ?? "") &&
    SHA.test(proof.trees.merge ?? "") &&
    exactKeys(proof.local, "sha,statuses") &&
    proof.local.sha === proof.pr.headRefOid &&
    Array.isArray(proof.local.statuses) &&
    proof.local.statuses.length === 0 &&
    exactKeys(stage, "reason,skipped") &&
    stage.skipped === true &&
    stage.reason === BYPASS_STAGE_REASON &&
    proof.business === null &&
    proof.check === null &&
    proof.floorEvidenceSha256 === null &&
    exactKeys(proof.build, "artifactSha256") &&
    HASH.test(proof.build.artifactSha256 ?? ""),
  );
}

/**
 * Git exports GIT_DIR/GIT_WORK_TREE/GIT_INDEX_FILE into hook processes. Honouring them here
 * redirects every cwd-scoped lookup to the invoking repository, so hermetic fixtures and
 * worktree-scoped release receipts read the wrong archive. Resolve against `cwd` only.
 */
const cwdScopedGitEnv = () =>
  Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));

export function localReceiptRoot(cwd = process.cwd()) {
  const common = execFileSync("git", ["rev-parse", "--git-common-dir"], {
    cwd,
    env: cwdScopedGitEnv(),
    encoding: "utf8",
    shell: false,
    windowsHide: true,
  }).trim();
  return resolve(cwd, common, "local-release-evidence");
}

function validBase(value) {
  try {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/"
    );
  } catch {
    return false;
  }
}

/** These local records attest executed checks, not a fabricated GitHub workflow. */
export function validLocalStage(stage, head, tree) {
  if (stage?.mode === "local-fixture+remote-contract") return validFixtureStage(stage, head, tree);
  const preview = stage?.mode === BOT_PREVIEW_MODE;
  const business = stage?.business;
  const checks = business?.checks;
  return Boolean(
    SHA.test(head ?? "") &&
    SHA.test(tree ?? "") &&
    stage?.version === 1 &&
    (preview
      ? stage.check?.path === BOT_PREVIEW_CHECK && HASH.test(stage.previewSha256 ?? "")
      : stage.mode === "local-remote") &&
    stage.head === head &&
    stage.tree === tree &&
    stage.build?.status === 0 &&
    HASH.test(stage.build.artifactSha256 ?? "") &&
    stage.bundle?.status === 0 &&
    HASH.test(stage.check?.sha256 ?? "") &&
    business?.environment === "remote" &&
    business.sourceTree === tree &&
    business.remoteBindings === true &&
    business.mocked === false &&
    validBase(business.base) &&
    HASH.test(business.evidenceSha256 ?? "") &&
    Array.isArray(checks) &&
    checks.length > 0 &&
    checks.every(
      (check) =>
        typeof check?.name === "string" &&
        /^[A-Za-z0-9][A-Za-z0-9 _./:-]{0,127}$/.test(check.name) &&
        check.status === 0,
    ) &&
    new Set(checks.map((check) => check.name)).size === checks.length,
  );
}

function readArchive(receiptRoot, head, tree) {
  let receipt, stage, businessBytes, business;
  try {
    receipt = JSON.parse(readFileSync(join(receiptRoot, head, "preflight.json"), "utf8"));
    stage = JSON.parse(readFileSync(join(receiptRoot, head, "stage.json"), "utf8"));
    businessBytes = readFileSync(join(receiptRoot, head, "business.json"));
    business = JSON.parse(businessBytes.toString("utf8"));
  } catch {
    blocked("exact PR head local receipts are missing or invalid");
  }
  if (!validReceipt(receipt, head, tree)) blocked("local preflight does not match the exact PR head and tree");
  if (!validLocalStage(stage, head, tree))
    blocked("stage verification does not match the PR head tree and declared coverage");
  if (stage.mode === "local-fixture+remote-contract") {
    let remoteBytes;
    try {
      remoteBytes = readFileSync(join(receiptRoot, head, "remote-contract.json"));
    } catch {
      blocked("remote contract archive missing");
    }
    if (!fixtureArchiveMatches(stage, businessBytes, remoteBytes))
      blocked("fixture or remote archive differs from stage");
    try {
      verifyFixtureGitInputs(stage, (args) =>
        execFileSync("git", ["--git-dir", dirname(receiptRoot), ...args], {
          env: cwdScopedGitEnv(),
          encoding: "utf8",
          shell: false,
          windowsHide: true,
          maxBuffer: 8 * 1024 * 1024,
        }),
      );
    } catch {
      blocked("fixture stage source provenance changed");
    }
    return { receipt, stage };
  }
  if (createHash("sha256").update(businessBytes).digest("hex") !== stage.business.evidenceSha256)
    blocked("archived business evidence digest does not match the executed stage record");
  if (
    ["base", "environment", "sourceTree", "remoteBindings", "mocked", "checks"].some(
      (key) => JSON.stringify(business?.[key]) !== JSON.stringify(stage.business[key]),
    )
  )
    blocked("archived business evidence fields differ from the stage record");
  if (stage.mode === BOT_PREVIEW_MODE) {
    try {
      verifyPreviewReleaseArchive(
        stage,
        {
          business: businessBytes.toString("utf8"),
          preview: readFileSync(join(receiptRoot, head, "remote-preview.json"), "utf8"),
        },
        receiptRoot,
        (args) =>
          execFileSync("git", ["--git-dir", dirname(receiptRoot), ...args], {
            env: cwdScopedGitEnv(),
            encoding: "utf8",
            shell: false,
            windowsHide: true,
            maxBuffer: 8 * 1024 * 1024,
          }),
      );
    } catch {
      blocked("remote preview archive or source provenance differs from the executed stage");
    }
  }
  return { receipt, stage };
}

function headEvidence(repo, head, api) {
  if (!SHA.test(head ?? "")) blocked("invalid PR head SHA");
  const prefix = `repos/${repo}/`;
  const statusPages = api(`${prefix}commits/${head}/status?per_page=100`, { paginate: true });
  if (
    !Array.isArray(statusPages) ||
    !statusPages.length ||
    statusPages.some((page) => page?.sha !== head || !Array.isArray(page.statuses))
  )
    blocked("invalid exact-head local status response");
  const local = { sha: head, statuses: statusPages.flatMap((page) => page.statuses) };
  if (!localStatusPasses(local, head)) blocked("one successful exact-head local/preflight status is required");
  const commit = api(`${prefix}git/commits/${head}`);
  if (commit?.sha !== head || !SHA.test(commit.tree?.sha ?? "")) blocked("PR head Git tree identity is unavailable");
  return { local, tree: commit.tree.sha };
}

export function localReleaseGatePasses(proof, mergeSha) {
  const head = proof?.pr?.headRefOid;
  const tree = proof?.trees?.head;
  return Boolean(
    SHA.test(mergeSha ?? "") &&
    proof?.mainSha === mergeSha &&
    proof.pr?.state === "MERGED" &&
    proof.pr.mergeCommit?.oid === mergeSha &&
    proof.pr.baseRefName === "main" &&
    Number.isSafeInteger(proof.number) &&
    proof.number > 0 &&
    proof?.evidenceMode !== "bypass" &&
    SHA.test(tree ?? "") &&
    tree === proof.trees.merge &&
    localStatusPasses(proof.local, head) &&
    validReceipt(proof.receipt, head, tree) &&
    validLocalStage(proof.stage, head, tree),
  );
}

export function readLocalReleaseEvidence(repo, mergeSha, { api = ghApi, receiptRoot } = {}) {
  if (!validRepository(repo) || !SHA.test(mergeSha ?? "")) throw new Error("Expected release SHA and repository.");
  const prefix = `repos/${repo}/`;
  const main = api(prefix + "git/ref/heads/main");
  if (main?.object?.sha !== mergeSha) blocked("release commit is not the current remote main");
  const historical = readHistoricalLocalReleaseEvidence(repo, mergeSha, { api, receiptRoot });
  const { kind: _kind, mergeSha: _mergeSha, ...fields } = historical;
  return { ...fields, mainSha: mergeSha };
}

/** Historical proof never satisfies localReleaseGatePasses or authorizes uploading an old commit. */
export function readHistoricalLocalReleaseEvidence(repo, mergeSha, { api = ghApi, receiptRoot } = {}) {
  if (!validRepository(repo) || !SHA.test(mergeSha ?? "")) throw new Error("Expected release SHA and repository.");
  const prefix = `repos/${repo}/`;
  const pull = readMergedPull(repo, mergeSha, api);
  const head = pull.head.sha;
  const evidence = headEvidence(repo, head, api);
  const merge = api(`${prefix}git/commits/${mergeSha}`);
  if (merge?.sha !== mergeSha || merge.tree?.sha !== evidence.tree)
    blocked("merge source tree differs from the verified PR head tree");
  const proof = {
    number: pull.number,
    mainSha: mergeSha,
    pr: { state: "MERGED", mergeCommit: { oid: mergeSha }, baseRefName: "main", headRefOid: head },
    local: evidence.local,
    trees: { head: evidence.tree, merge: merge.tree.sha },
    ...readArchive(receiptRoot ?? localReceiptRoot(), head, evidence.tree),
  };
  if (!localReleaseGatePasses(proof, mergeSha)) blocked("local release evidence is incomplete");
  const { mainSha: _mainSha, ...fields } = proof;
  return { ...fields, kind: "historical-merged", mergeSha };
}

/** Inspect pre-merge evidence for review; only readLocalReleaseEvidence can authorize upload. */
export function readLocalPrEvidence(repo, number, { api = ghApi, receiptRoot } = {}) {
  if (!validRepository(repo) || !Number.isSafeInteger(number) || number <= 0)
    throw new Error("Expected repository and PR number.");
  const pull = api(`repos/${repo}/pulls/${number}`);
  if (
    pull?.number !== number ||
    pull.state !== "open" ||
    pull.merged !== false ||
    pull.merged_at !== null ||
    pull.base?.ref !== "main" ||
    pull.base.repo?.full_name !== repo ||
    !SHA.test(pull.head?.sha ?? "")
  )
    blocked("an open main PR with an exact head is required");
  const head = pull.head.sha;
  const evidence = headEvidence(repo, head, api);
  return {
    number,
    pr: { state: "OPEN", baseRefName: "main", headRefOid: head },
    local: evidence.local,
    trees: { head: evidence.tree },
    ...readArchive(receiptRoot ?? localReceiptRoot(), head, evidence.tree),
  };
}
