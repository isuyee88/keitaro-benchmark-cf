import { spawnSync } from "node:child_process";

function diagnostic(stderr) {
  let message = String(stderr ?? "");
  for (const key of ["GH_TOKEN", "GITHUB_TOKEN"]) {
    if (process.env[key]) message = message.replaceAll(process.env[key], "[REDACTED]");
  }
  return message
    .replace(/github_pat_[A-Za-z0-9_]+|gh[pousr]_[A-Za-z0-9]+/g, "[REDACTED]")
    .replace(/Authorization:[^\r\n]*/gi, "Authorization: [REDACTED]")
    .slice(0, 1000)
    .trim();
}

export function ghApi(endpoint, { paginate = false } = {}, run = spawnSync) {
  const args = ["api", "--method", "GET", ...(paginate ? ["--paginate", "--slurp"] : []), endpoint];
  const result = run("gh", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.status !== 0) {
    throw new Error(
      "Unable to read release evidence for " +
        endpoint +
        " (exit " +
        result.status +
        "): " +
        diagnostic(result.stderr || result.error?.message),
    );
  }
  return JSON.parse(result.stdout);
}

export function readReleaseEvidence(repo, sha, api = ghApi) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "") || !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/.test(repo ?? "")) {
    throw new Error("Expected release SHA and GITHUB_REPOSITORY.");
  }
  const prefix = "repos/" + repo + "/";
  const associated = api(prefix + "commits/" + sha + "/pulls?per_page=100", { paginate: true }).flat();
  const merged = associated.find(
    (pr) =>
      pr.merged_at &&
      pr.base?.ref === "main" &&
      pr.merge_commit_sha === sha &&
      /^[0-9a-f]{40}$/.test(pr.head?.sha ?? ""),
  );
  if (!merged) throw new Error("Production release requires a merged main PR for this exact SHA.");
  const head = merged.head.sha;
  const checkPages = api(prefix + "commits/" + head + "/check-runs?filter=all&per_page=100", { paginate: true });
  const statusPages = api(prefix + "commits/" + head + "/status?per_page=100", { paginate: true });
  if (!statusPages.length || statusPages.some((page) => page.sha !== head)) {
    throw new Error("Release status evidence must match the exact PR head SHA.");
  }
  const pr = {
    state: "MERGED",
    mergeCommit: { oid: merged.merge_commit_sha },
    baseRefName: merged.base.ref,
    headRefOid: head,
    statusCheckRollup: checkPages
      .flatMap((page) => page.check_runs)
      .filter((check) => check.head_sha === head && check.app?.slug === "github-actions")
      .map((check) => ({
        name: check.name,
        status: check.status?.toUpperCase(),
        conclusion: check.conclusion?.toUpperCase(),
        // Cancelled-before-start reruns still supersede an older successful check.
        startedAt: check.started_at ?? check.completed_at,
      })),
  };
  const headCommit = api(prefix + "git/commits/" + head);
  const releaseCommit = api(prefix + "git/commits/" + sha);
  return {
    number: merged.number,
    pr,
    local: { sha: head, statuses: statusPages.flatMap((page) => page.statuses) },
    trees: { head: headCommit.tree?.sha, merge: releaseCommit.tree?.sha },
  };
}
