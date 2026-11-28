import { spawnSync } from "node:child_process";
const REQUIRED_JOBS = Object.freeze(["verify", "drift", "preview-e2e"]);
const CLOSED_PR_PAGE_SIZE = 100;
const MAX_CLOSED_PR_PAGES = 10;
const positiveId = (value) => Number.isSafeInteger(value) && value > 0;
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
function blocked(reason, endpoint) {
  throw new Error("Release blocked: " + reason + " (" + endpoint + ").");
}
export function ghApi(endpoint, { paginate = false } = {}, invoke = spawnSync) {
  const args = ["api", "--method", "GET", ...(paginate ? ["--paginate", "--slurp"] : []), endpoint];
  const options = { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 };
  let result = invoke("gh", args, options);
  // Retry only the transport failures seen while reading repository evidence.
  const transportError =
    /^(?:Get "https:\/\/api\.github\.com\/[^"\r\n]+": )?(?:unexpected EOF|stream error: stream ID \d+; CANCEL; received from peer)$/;
  if (
    result.status === 1 &&
    !result.error &&
    /^repos\/[\w.-]+\/[\w.-]+\//.test(endpoint) &&
    transportError.test(String(result.stderr ?? "").trim())
  ) {
    const godebug =
      process.env.GODEBUG?.split(",").filter((setting) => setting && !setting.startsWith("http2client=")) ?? [];
    result = invoke("gh", args, {
      ...options,
      env: { ...process.env, GODEBUG: [...godebug, "http2client=0"].join(",") },
    });
  }
  if (result.status !== 0) {
    const detail = result.error ? String(result.error.code ?? "") + " " + result.error.message : result.stderr;
    throw new Error(
      "Unable to read release evidence for " + endpoint + " (exit " + result.status + "): " + diagnostic(detail),
    );
  }
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error("Invalid JSON release evidence for " + endpoint + ".");
  }
}
function pages(api, endpoint, key) {
  const payload = api(endpoint, { paginate: true });
  if (!Array.isArray(payload) || !payload.length || payload.some((page) => !Array.isArray(key ? page?.[key] : page))) {
    blocked("invalid paginated response shape", endpoint);
  }
  return key ? payload.flatMap((page) => page[key]) : payload.flat();
}
function verifiedJobs(api, prefix, repo, head) {
  const runsUrl = prefix + "actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + head + "&per_page=100";
  const runs = pages(api, runsUrl, "workflow_runs");
  if (!runs.length) blocked("CI workflow evidence missing", runsUrl);
  if (
    runs.some(
      (run) =>
        run?.path !== ".github/workflows/ci.yml" ||
        run.event !== "pull_request" ||
        run.head_sha !== head ||
        run.repository?.full_name !== repo ||
        !positiveId(run.id) ||
        !positiveId(run.run_number) ||
        !positiveId(run.run_attempt) ||
        !positiveId(run.check_suite_id),
    )
  ) {
    blocked("invalid CI workflow identity", runsUrl);
  }
  if (
    new Set(runs.map((run) => run.id)).size !== runs.length ||
    new Set(runs.map((run) => run.run_number)).size !== runs.length
  ) {
    blocked("ambiguous CI run identity", runsUrl);
  }
  if (runs.some((run) => run.status !== "completed")) blocked("pending CI run or rerun", runsUrl);
  // run_number increases per workflow; reruns use the same number and increment run_attempt.
  // Never infer rerun order from optional timestamps or response pagination order.
  const latest = runs.reduce((a, b) => (a.run_number > b.run_number ? a : b));
  if (latest.conclusion !== "success") blocked("latest CI run did not succeed", runsUrl);
  const jobsUrl = prefix + "actions/runs/" + latest.id + "/attempts/" + latest.run_attempt + "/jobs?per_page=100";
  const jobs = pages(api, jobsUrl, "jobs");
  const checksUrl = prefix + "commits/" + head + "/check-runs?filter=all&per_page=100";
  const checks = pages(api, checksUrl, "check_runs");
  return REQUIRED_JOBS.map((name) => {
    const matches = jobs.filter((job) => job?.name === name);
    if (matches.length !== 1)
      blocked(matches.length ? "ambiguous required job " + name : "missing required job " + name, jobsUrl);
    const job = matches[0];
    if (
      job.run_id !== latest.id ||
      job.run_attempt !== latest.run_attempt ||
      job.head_sha !== head ||
      job.status !== "completed" ||
      job.conclusion !== "success"
    ) {
      blocked("required job did not succeed in selected attempt: " + name, jobsUrl);
    }
    const linked = checks.filter(
      (check) =>
        positiveId(check?.id) && job.check_run_url === "https://api.github.com/" + prefix + "check-runs/" + check.id,
    );
    if (
      linked.length !== 1 ||
      linked[0].head_sha !== head ||
      linked[0].app?.slug !== "github-actions" ||
      linked[0].check_suite?.id !== latest.check_suite_id ||
      linked[0].name !== name ||
      linked[0].status !== "completed" ||
      linked[0].conclusion !== "success"
    ) {
      blocked("required check identity or result mismatch: " + name, checksUrl);
    }
    return { name, status: "COMPLETED", conclusion: "SUCCESS" };
  });
}
function matchesMergedPull(pr, repo, sha) {
  return Boolean(
    pr?.merged_at &&
    pr.base?.ref === "main" &&
    pr.base.repo?.full_name === repo &&
    pr.merge_commit_sha === sha &&
    positiveId(pr.number) &&
    /^[0-9a-f]{40}$/.test(pr.head?.sha ?? ""),
  );
}
function validClosedPull(pr, repo) {
  return Boolean(
    positiveId(pr?.number) &&
    pr.state === "closed" &&
    pr.base?.ref === "main" &&
    pr.base.repo?.full_name === repo &&
    /^[0-9a-f]{40}$/.test(pr.head?.sha ?? "") &&
    (pr.merge_commit_sha === null || /^[0-9a-f]{40}$/.test(pr.merge_commit_sha ?? "")) &&
    (pr.merged_at === null || (typeof pr.merged_at === "string" && Number.isFinite(Date.parse(pr.merged_at)))),
  );
}
function discoverClosedPull(api, prefix, repo, sha) {
  let seen = [];
  let matches = [];
  for (let page = 1; page <= MAX_CLOSED_PR_PAGES; page++) {
    const endpoint =
      prefix +
      "pulls?state=closed&base=main&sort=updated&direction=desc&per_page=" +
      CLOSED_PR_PAGE_SIZE +
      "&page=" +
      page;
    // Fetch pages individually: --paginate could consume an unbounded history before enforcing the cap.
    const entries = api(endpoint);
    if (
      !Array.isArray(entries) ||
      entries.length > CLOSED_PR_PAGE_SIZE ||
      entries.some((pr) => !validClosedPull(pr, repo))
    )
      blocked("invalid closed PR page or record shape", endpoint);
    const numbers = [...seen, ...entries.map((pr) => pr.number)];
    if (new Set(numbers).size !== numbers.length) blocked("duplicate closed PR identity", endpoint);
    seen = numbers;
    matches = [...matches, ...entries.filter((pr) => matchesMergedPull(pr, repo, sha))];
    // A match is insufficient until every page has been inspected for ambiguity.
    if (entries.length === CLOSED_PR_PAGE_SIZE) continue;
    if (matches.length !== 1) blocked("requires one merged main PR for this repository and exact SHA", endpoint);
    const candidate = matches[0];
    const detailUrl = prefix + "pulls/" + candidate.number;
    const detail = api(detailUrl);
    if (
      !validClosedPull(detail, repo) ||
      !matchesMergedPull(detail, repo, sha) ||
      detail.merged !== true ||
      detail.number !== candidate.number ||
      detail.head.sha !== candidate.head.sha ||
      detail.merged_at !== candidate.merged_at
    )
      blocked("PR detail does not confirm listed identity", detailUrl);
    return detail;
  }
  blocked("closed PR scan incomplete at page limit", prefix + "pulls");
}
/** Git/PR identity only: local releases must never invent or query Actions success. */
export function readMergedPull(repo, sha, api = ghApi) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "") || !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/.test(repo ?? ""))
    throw new Error("Expected release SHA and repository.");
  const prefix = "repos/" + repo + "/";
  const endpoint = prefix + "commits/" + sha + "/pulls?per_page=100";
  const associated = pages(api, endpoint);
  const numbers = associated.map((pr) => pr?.number).filter(positiveId);
  if (new Set(numbers).size !== numbers.length) blocked("duplicate associated PR identity", endpoint);
  const matches = associated.length
    ? associated.filter((pr) => matchesMergedPull(pr, repo, sha))
    : [discoverClosedPull(api, prefix, repo, sha)];
  if (matches.length !== 1) blocked("requires one merged main PR for this repository and exact SHA", endpoint);
  const candidate = matches[0];
  const detailUrl = prefix + "pulls/" + candidate.number;
  const detail = api(detailUrl);
  if (
    !validClosedPull(detail, repo) ||
    !matchesMergedPull(detail, repo, sha) ||
    detail.merged !== true ||
    detail.number !== candidate.number ||
    detail.head.sha !== candidate.head.sha ||
    detail.merged_at !== candidate.merged_at
  )
    blocked("PR detail does not confirm listed identity", detailUrl);
  return detail;
}
export function readReleaseEvidence(repo, sha, api = ghApi) {
  if (!/^[0-9a-f]{40}$/.test(sha ?? "") || !/^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/.test(repo ?? "")) {
    throw new Error("Expected release SHA and GITHUB_REPOSITORY.");
  }
  const prefix = "repos/" + repo + "/";
  const pullsUrl = prefix + "commits/" + sha + "/pulls?per_page=100";
  const associated = pages(api, pullsUrl);
  const numbers = associated.map((pr) => pr?.number).filter(positiveId);
  if (new Set(numbers).size !== numbers.length) blocked("duplicate associated PR identity", pullsUrl);
  // An empty association index may lag PR details after squash merge. Errors or nonempty invalid evidence never fall back.
  const merged = associated.length
    ? associated.filter((pr) => matchesMergedPull(pr, repo, sha))
    : [discoverClosedPull(api, prefix, repo, sha)];
  if (merged.length !== 1) blocked("requires one merged main PR for this repository and exact SHA", pullsUrl);
  const pull = merged[0],
    head = pull.head.sha;
  const rollup = verifiedJobs(api, prefix, repo, head);
  const statusUrl = prefix + "commits/" + head + "/status?per_page=100";
  const statusPages = api(statusUrl, { paginate: true });
  if (!Array.isArray(statusPages) || !statusPages.length || statusPages.some((page) => !Array.isArray(page?.statuses)))
    blocked("invalid status response shape", statusUrl);
  if (statusPages.some((page) => page.sha !== head))
    blocked("status evidence must match the exact PR head SHA", statusUrl);
  const headUrl = prefix + "git/commits/" + head,
    mergeUrl = prefix + "git/commits/" + sha;
  const headCommit = api(headUrl),
    releaseCommit = api(mergeUrl);
  if (headCommit?.sha !== head) blocked("head commit identity mismatch", headUrl);
  if (releaseCommit?.sha !== sha) blocked("release commit identity mismatch", mergeUrl);
  return {
    number: pull.number,
    pr: {
      state: "MERGED",
      mergeCommit: { oid: pull.merge_commit_sha },
      baseRefName: pull.base.ref,
      headRefOid: head,
      statusCheckRollup: rollup,
    },
    local: { sha: head, statuses: statusPages.flatMap((page) => page.statuses) },
    trees: { head: headCommit.tree?.sha, merge: releaseCommit.tree?.sha },
  };
}
