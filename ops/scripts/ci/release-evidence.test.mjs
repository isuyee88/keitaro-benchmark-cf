import test from "node:test";
import assert from "node:assert/strict";
import { ghApi, readReleaseEvidence } from "./release-evidence.mjs";
import { mergeGatePasses } from "../dev/preflight-evidence.mjs";
const repo = "owner/repo";
const sha = "c".repeat(40),
  head = "a".repeat(40),
  tree = "b".repeat(40);
const prefix = "repos/" + repo + "/";
const pullsUrl = prefix + "commits/" + sha + "/pulls?per_page=100";
const checksUrl = prefix + "commits/" + head + "/check-runs?filter=all&per_page=100";
const statusUrl = prefix + "commits/" + head + "/status?per_page=100";
const headUrl = prefix + "git/commits/" + head,
  mergeUrl = prefix + "git/commits/" + sha;
const runsUrl = prefix + "actions/workflows/ci.yml/runs?event=pull_request&head_sha=" + head + "&per_page=100";
const jobsUrl = prefix + "actions/runs/42/attempts/2/jobs?per_page=100";
const pull = {
  number: 185,
  merged_at: "2026-11-08T00:00:00Z",
  base: { ref: "main", repo: { full_name: repo } },
  merge_commit_sha: sha,
  head: { sha: head },
};
const run = {
  id: 42,
  run_number: 10,
  run_attempt: 2,
  check_suite_id: 7,
  path: ".github/workflows/ci.yml",
  event: "pull_request",
  head_sha: head,
  repository: { full_name: repo },
  status: "completed",
  conclusion: "success",
};
const checks = ["verify", "drift", "preview-e2e"].map((name, i) => ({
  id: i + 1,
  name,
  head_sha: head,
  app: { slug: "github-actions" },
  check_suite: { id: 7 },
  status: "completed",
  conclusion: "success",
  started_at: "2026-11-08T00:00:00Z",
}));
const jobs = checks.map((check) => ({
  id: check.id,
  name: check.name,
  head_sha: head,
  run_id: 42,
  run_attempt: 2,
  check_run_url: "https://api.github.com/" + prefix + "check-runs/" + check.id,
  status: "completed",
  conclusion: "success",
}));
function fixture(overrides = {}) {
  const data = {
    [pullsUrl]: [[], [pull]],
    [checksUrl]: [{ check_runs: checks.slice(0, 1) }, { check_runs: checks.slice(1) }],
    [statusUrl]: [
      { sha: head, statuses: [] },
      { sha: head, statuses: [{ context: "local/preflight", state: "success" }] },
    ],
    [headUrl]: { sha: head, tree: { sha: tree } },
    [mergeUrl]: { sha, tree: { sha: tree }, parents: [{ sha: "d".repeat(40) }] },
    [runsUrl]: [{ workflow_runs: [] }, { workflow_runs: [run] }],
    [jobsUrl]: [{ jobs: jobs.slice(0, 1) }, { jobs: jobs.slice(1) }],
    ...overrides,
  };
  const calls = [];
  const api = (endpoint, options) => {
    calls.push({ endpoint, options });
    assert.ok(Object.hasOwn(data, endpoint), "Unexpected endpoint " + endpoint);
    return structuredClone(data[endpoint]);
  };
  return { api, calls };
}
function evidence(overrides) {
  return readReleaseEvidence(repo, sha, fixture(overrides).api);
}
function passes(value) {
  return mergeGatePasses(value.pr, sha, value.local, value.trees);
}
test("REST reader paginates all evidence and binds workflow, attempt, job and check identities", () => {
  const { api, calls } = fixture();
  const result = readReleaseEvidence(repo, sha, api);
  assert.equal(passes(result), true);
  assert.equal(result.number, 185);
  assert.equal(calls.filter((call) => call.options?.paginate).length, 5);
  assert.equal(result.pr.headRefOid, head);
});
test("merged PR must belong to this repository and exact production SHA", () => {
  for (const candidate of [
    null,
    { ...pull, merged_at: null },
    { ...pull, base: { ...pull.base, ref: "other" } },
    { ...pull, base: { ...pull.base, repo: { full_name: "other/repo" } } },
    { ...pull, merge_commit_sha: head },
    { ...pull, head: { sha: "bad" } },
  ]) {
    assert.throws(() => evidence({ [pullsUrl]: [[candidate].filter(Boolean)] }), /merged main PR/);
  }
});
test("wrong app, head, name or check suite cannot satisfy required jobs", () => {
  for (const change of [
    { head_sha: sha },
    { app: { slug: "other-app" } },
    { name: "fake" },
    { check_suite: { id: 8 } },
  ]) {
    assert.throws(
      () => evidence({ [checksUrl]: [{ check_runs: checks.map((check) => ({ ...check, ...change })) }] }),
      /check identity/,
    );
  }
});
test("workflow path, event, head and repository are explicit provenance", () => {
  for (const change of [
    { path: ".github/workflows/fake.yml" },
    { event: "push" },
    { head_sha: sha },
    { repository: { full_name: "other/repo" } },
    { run_number: null },
    { run_attempt: null },
  ]) {
    assert.throws(() => evidence({ [runsUrl]: [{ workflow_runs: [{ ...run, ...change }] }] }), /workflow identity/);
  }
  assert.throws(() => evidence({ [runsUrl]: [{ workflow_runs: [] }] }), /workflow.*missing/);
});
test("run number ordering accepts a newer success but rejects latest failures regardless of timestamps/page order", () => {
  const old = { ...run, id: 41, run_number: 9, conclusion: "failure" };
  for (const runs of [
    [old, run],
    [run, old],
  ]) {
    assert.equal(passes(evidence({ [runsUrl]: [{ workflow_runs: runs }] })), true);
  }
  for (const conclusion of ["failure", "cancelled", "skipped"]) {
    const newest = { ...run, id: 43, run_number: 11, conclusion, started_at: null, completed_at: null };
    assert.throws(() => evidence({ [runsUrl]: [{ workflow_runs: [run, newest] }] }), /latest CI run/);
  }
});
test("queued/running reruns and ambiguous run identities fail closed", () => {
  for (const status of ["queued", "in_progress", "waiting"]) {
    assert.throws(
      () =>
        evidence({
          [runsUrl]: [{ workflow_runs: [run, { ...run, id: 41, run_number: 9, status, conclusion: null }] }],
        }),
      /pending CI/,
    );
  }
  for (const duplicate of [
    { ...run, id: 43 },
    { ...run, run_number: 11 },
  ]) {
    assert.throws(() => evidence({ [runsUrl]: [{ workflow_runs: [run, duplicate] }] }), /ambiguous.*run/);
  }
});
test("required job must be unique and belong to the selected run attempt and check URL", () => {
  for (const change of [
    { run_id: 99 },
    { run_attempt: 1 },
    { head_sha: sha },
    { check_run_url: "https://example.invalid/check-runs/1" },
    { status: "queued", conclusion: null },
    { conclusion: "failure" },
  ]) {
    assert.throws(
      () => evidence({ [jobsUrl]: [{ jobs: jobs.map((job, i) => (i === 0 ? { ...job, ...change } : job)) }] }),
      /job|check identity/,
    );
  }
  assert.throws(() => evidence({ [jobsUrl]: [{ jobs: [...jobs, jobs[0]] }] }), /ambiguous.*job/);
  assert.throws(() => evidence({ [jobsUrl]: [{ jobs: jobs.slice(1) }] }), /missing.*job/);
});
test("an unrelated same-named green check cannot hide a failed expected check", () => {
  const failed = checks.map((check, i) => (i === 0 ? { ...check, conclusion: "failure" } : check));
  assert.throws(
    () => evidence({ [checksUrl]: [{ check_runs: [...failed, { ...checks[0], id: 99 }] }] }),
    /check identity/,
  );
});
test("stale/ambiguous local status, source tree mismatch and wrong commit identity block release", () => {
  assert.throws(() => evidence({ [statusUrl]: [{ sha, statuses: [] }] }), /status.*SHA/);
  assert.equal(
    passes(
      evidence({
        [statusUrl]: [
          {
            sha: head,
            statuses: [
              { context: "local/preflight", state: "success" },
              { context: "local/preflight", state: "success" },
            ],
          },
        ],
      }),
    ),
    false,
  );
  assert.equal(passes(evidence({ [mergeUrl]: { sha, tree: { sha: head } } })), false);
  for (const endpoint of [headUrl, mergeUrl]) {
    assert.throws(() => evidence({ [endpoint]: { sha: "d".repeat(40), tree: { sha: tree } } }), /commit identity/);
  }
});
test("malformed pages report the specific endpoint without dumping response bodies", () => {
  for (const endpoint of [pullsUrl, checksUrl, statusUrl, runsUrl, jobsUrl]) {
    assert.throws(
      () => evidence({ [endpoint]: [{}] }),
      (error) => error.message.includes(endpoint),
    );
  }
});
test("REST calls use explicit GET pagination and never invoke GraphQL", () => {
  let seen;
  const invoke = (command, args) => {
    seen = { command, args };
    return { status: 0, stdout: "[[],[]]" };
  };
  assert.deepEqual(ghApi("repos/owner/repo/commits", { paginate: true }, invoke), [[], []]);
  assert.deepEqual(seen, {
    command: "gh",
    args: ["api", "--method", "GET", "--paginate", "--slurp", "repos/owner/repo/commits"],
  });
});
test("API and parse errors are bounded, redacted and endpoint-specific", () => {
  const invoke = () => ({
    status: 1,
    stderr:
      "Resource not accessible by integration github_pat_sensitive_value\nAuthorization: Bearer hidden\n" +
      "x".repeat(2000),
  });
  assert.throws(
    () => ghApi("repos/owner/repo/commits", {}, invoke),
    (error) => {
      assert.match(error.message, /Resource not accessible by integration/);
      assert.match(error.message, /repos\/owner\/repo\/commits/);
      assert.doesNotMatch(error.message, /sensitive_value|Bearer hidden/);
      assert.ok(error.message.length < 1300);
      return true;
    },
  );
  assert.throws(
    () => ghApi("safe/endpoint", {}, () => ({ status: 0, stdout: "private-response-body" })),
    (error) => {
      assert.match(error.message, /Invalid JSON.*safe\/endpoint/);
      assert.doesNotMatch(error.message, /private-response-body/);
      return true;
    },
  );
});
test("invalid inputs fail before issuing REST requests", () => {
  for (const [badRepo, badSha] of [
    ["../bad", sha],
    [repo, "bad"],
  ]) {
    assert.throws(() => readReleaseEvidence(badRepo, badSha, () => assert.fail("API called")), /Expected/);
  }
});
