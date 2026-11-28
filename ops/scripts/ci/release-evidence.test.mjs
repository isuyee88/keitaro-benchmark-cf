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
const closedPull = { ...pull, state: "closed" };
const pullDetailUrl = prefix + "pulls/" + pull.number;
const closedPullsUrl = (page) =>
  prefix + "pulls?state=closed&base=main&sort=updated&direction=desc&per_page=100&page=" + page;
const unrelatedPulls = (page, size = 100) =>
  Array.from({ length: size }, (_, index) => ({
    ...closedPull,
    number: 1000 + page * 100 + index,
    merge_commit_sha: "d".repeat(40),
  }));
function fallbackData(overrides = {}) {
  return {
    [pullsUrl]: [[]],
    [closedPullsUrl(1)]: [closedPull],
    [pullDetailUrl]: { ...closedPull, merged: true },
    ...overrides,
  };
}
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
    assert.throws(() => evidence({ [pullsUrl]: [[candidate]] }), /merged main PR/);
  }
});

test("empty commit association discovers and rechecks a merged PR on the second closed-list page", () => {
  const { api, calls } = fixture(
    fallbackData({
      [closedPullsUrl(1)]: unrelatedPulls(1),
      [closedPullsUrl(2)]: [closedPull],
    }),
  );
  const result = readReleaseEvidence(repo, sha, api);
  assert.equal(passes(result), true);
  assert.equal(result.number, pull.number);
  assert.deepEqual(
    calls.slice(1, 4).map((call) => call.endpoint),
    [closedPullsUrl(1), closedPullsUrl(2), pullDetailUrl],
  );
  assert.ok(calls.slice(1, 4).every((call) => !call.options?.paginate));
});

test("nonempty invalid or ambiguous associations never use fallback", () => {
  for (const associated of [[null], [{ ...pull, merged_at: null }], [pull, { ...pull, number: 186 }], [pull, pull]]) {
    const { api, calls } = fixture({ [pullsUrl]: [associated] });
    assert.throws(() => readReleaseEvidence(repo, sha, api), /merged main PR|duplicate/);
    assert.equal(calls.length, 1);
  }
});

test("fallback requires a complete scan and exactly one matching merged PR", () => {
  for (const list of [[], [{ ...closedPull, merged_at: null }], [closedPull, { ...closedPull, number: 186 }]]) {
    assert.throws(() => evidence(fallbackData({ [closedPullsUrl(1)]: list })), /one merged main PR/);
  }
  // Finding a candidate on a full page must not skip later ambiguity.
  assert.throws(
    () =>
      evidence(
        fallbackData({
          [closedPullsUrl(1)]: [closedPull, ...unrelatedPulls(1, 99)],
          [closedPullsUrl(2)]: [{ ...closedPull, number: 186 }],
        }),
      ),
    /one merged main PR/,
  );
});

test("fallback blocks malformed pages and records, including unrelated entries", () => {
  for (const page of [
    null,
    {},
    [null],
    Array(101).fill(closedPull),
    [{ ...closedPull, number: 0 }],
    [{ ...closedPull, state: "open" }],
    [{ ...closedPull, base: { ref: "other", repo: { full_name: repo } } }],
    [{ ...closedPull, base: { ...closedPull.base, repo: { full_name: "other/repo" } } }],
    [{ ...closedPull, head: { sha: "bad" } }],
    [{ ...closedPull, merge_commit_sha: "bad" }],
    [{ ...closedPull, merged_at: "bad" }],
    [{ ...closedPull, merged_at: undefined }],
  ]) {
    assert.throws(() => evidence(fallbackData({ [closedPullsUrl(1)]: page })), /closed PR.*shape/);
  }
});

test("fallback blocks duplicate PR numbers within a page or across pages", () => {
  assert.throws(() => evidence(fallbackData({ [closedPullsUrl(1)]: [closedPull, closedPull] })), /duplicate/);
  assert.throws(
    () =>
      evidence(
        fallbackData({
          [closedPullsUrl(1)]: unrelatedPulls(1),
          [closedPullsUrl(2)]: [unrelatedPulls(1)[0], closedPull],
        }),
      ),
    /duplicate/,
  );
});

test("fallback allows a terminal tenth page but blocks a full tenth page without reading page eleven", () => {
  const fullPages = Object.fromEntries(
    Array.from({ length: 9 }, (_, index) => [closedPullsUrl(index + 1), unrelatedPulls(index + 1)]),
  );
  assert.equal(passes(evidence(fallbackData({ ...fullPages, [closedPullsUrl(10)]: [closedPull] }))), true);
  const { api, calls } = fixture(
    fallbackData({
      ...fullPages,
      [closedPullsUrl(10)]: [closedPull, ...unrelatedPulls(10, 99)],
    }),
  );
  assert.throws(() => readReleaseEvidence(repo, sha, api), /closed PR.*incomplete/);
  assert.equal(calls.at(-1).endpoint, closedPullsUrl(10));
});

test("fallback detail must confirm the listed merged PR identity", () => {
  for (const detail of [
    null,
    {},
    { ...closedPull, merged: false },
    { ...closedPull, merged: true, state: "open" },
    { ...closedPull, merged: true, number: 186 },
    { ...closedPull, merged: true, merged_at: null },
    { ...closedPull, merged: true, merge_commit_sha: head },
    { ...closedPull, merged: true, base: { ...closedPull.base, ref: "other" } },
    { ...closedPull, merged: true, base: { ...closedPull.base, repo: { full_name: "other/repo" } } },
    { ...closedPull, merged: true, head: { sha: "e".repeat(40) } },
    { ...closedPull, merged: true, merged_at: "2026-11-09T00:00:00Z" },
  ]) {
    assert.throws(() => evidence(fallbackData({ [pullDetailUrl]: detail })), /PR detail.*identity/);
  }
});

test("association and fallback transport failures never become permission to release", () => {
  for (const failedEndpoint of [pullsUrl, closedPullsUrl(1), pullDetailUrl]) {
    const { api, calls } = fixture(fallbackData());
    const expectedError = new Error("read failed");
    assert.throws(
      () =>
        readReleaseEvidence(repo, sha, (endpoint, options) => {
          if (endpoint === failedEndpoint) throw expectedError;
          return api(endpoint, options);
        }),
      (error) => error === expectedError,
    );
    if (failedEndpoint === pullsUrl) assert.equal(calls.length, 0);
  }
});

test("fallback preserves CI, check identity, local status and source-tree release gates", () => {
  for (const [override, message] of [
    [{ [runsUrl]: [{ workflow_runs: [{ ...run, conclusion: "failure" }] }] }, /latest CI run/],
    [{ [runsUrl]: [{ workflow_runs: [{ ...run, status: "in_progress" }] }] }, /pending CI/],
    [{ [runsUrl]: [{ workflow_runs: [{ ...run, event: "push" }] }] }, /workflow identity/],
    [{ [jobsUrl]: [{ jobs: jobs.slice(1) }] }, /missing required job/],
    [{ [jobsUrl]: [{ jobs: [...jobs, jobs[0]] }] }, /ambiguous required job/],
    [{ [jobsUrl]: [{ jobs: jobs.map((job) => ({ ...job, run_attempt: 1 })) }] }, /selected attempt/],
    [
      { [checksUrl]: [{ check_runs: checks.map((check) => ({ ...check, check_suite: { id: 99 } })) }] },
      /check identity/,
    ],
    [
      { [checksUrl]: [{ check_runs: checks.map((check) => ({ ...check, app: { slug: "other" } })) }] },
      /check identity/,
    ],
    [{ [statusUrl]: [{ sha, statuses: [] }] }, /exact PR head SHA/],
    [{ [headUrl]: { sha, tree: { sha: tree } } }, /head commit identity/],
  ])
    assert.throws(() => evidence(fallbackData(override)), message);
  for (const override of [
    { [statusUrl]: [{ sha: head, statuses: [{ context: "local/preflight", state: "failure" }] }] },
    { [statusUrl]: [{ sha: head, statuses: [1, 2].map(() => ({ context: "local/preflight", state: "success" })) }] },
    { [mergeUrl]: { sha, tree: { sha: "e".repeat(40) } } },
  ])
    assert.equal(passes(evidence(fallbackData(override))), false);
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

test("release evidence falls back once to HTTP/1.1 on the observed GET transport failures", () => {
  const endpoint = "repos/owner/repo/pulls?state=closed&base=main";
  for (const stderr of ["unexpected EOF", "stream error: stream ID 1; CANCEL; received from peer"]) {
    const calls = [];
    const invoke = (program, args, options) => {
      calls.push({ program, args, options });
      return calls.length === 1 ? { status: 1, stderr } : { status: 0, stdout: "[[]]" };
    };
    assert.deepEqual(ghApi(endpoint, { paginate: true }, invoke), [[]]);
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0].args, ["api", "--method", "GET", "--paginate", "--slurp", endpoint]);
    assert.deepEqual(calls[1].args, calls[0].args);
    assert.equal(calls[1].program, "gh");
    assert.equal(calls[1].options.env.GODEBUG.split(",").at(-1), "http2client=0");
  }
});

test("release evidence does not retry HTTP errors, invalid JSON or a failed HTTP/1.1 fallback", () => {
  for (const [failure, expectedCalls] of [
    [{ status: 1, stderr: "gh: HTTP 403: unexpected EOF" }, 1],
    [{ status: 0, stdout: "invalid JSON" }, 1],
    [{ status: 1, stderr: "unexpected EOF" }, 2],
  ]) {
    let calls = 0;
    assert.throws(() =>
      ghApi("repos/owner/repo/commits", {}, () => {
        calls++;
        return failure;
      }),
    );
    assert.equal(calls, expectedCalls);
  }
});
