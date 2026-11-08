import test from "node:test";
import assert from "node:assert/strict";
import { ghApi, readReleaseEvidence } from "./release-evidence.mjs";
import { mergeGatePasses } from "../dev/preflight-evidence.mjs";
const repo = "owner/repo";
const sha = "c".repeat(40);
const head = "a".repeat(40);
const tree = "b".repeat(40);
const pull = {
  number: 185,
  merged_at: "2026-11-08T00:00:00Z",
  base: { ref: "main" },
  merge_commit_sha: sha,
  head: { sha: head },
};
const checks = ["verify", "drift", "preview-e2e"].map((name, i) => ({
  id: i + 1,
  name,
  head_sha: head,
  app: { slug: "github-actions" },
  status: "completed",
  conclusion: "success",
  started_at: "2026-11-08T00:00:00Z",
}));
const prefix = "repos/" + repo + "/";
const pullsUrl = prefix + "commits/" + sha + "/pulls?per_page=100";
const checksUrl = prefix + "commits/" + head + "/check-runs?filter=all&per_page=100";
const statusUrl = prefix + "commits/" + head + "/status?per_page=100";
const headUrl = prefix + "git/commits/" + head;
const mergeUrl = prefix + "git/commits/" + sha;
function fixture(overrides = {}) {
  const data = {
    [pullsUrl]: [[], [pull]],
    [checksUrl]: [{ check_runs: checks.slice(0, 1) }, { check_runs: checks.slice(1) }],
    [statusUrl]: [
      { sha: head, statuses: [] },
      { sha: head, statuses: [{ context: "local/preflight", state: "success" }] },
    ],
    [headUrl]: { tree: { sha: tree } },
    [mergeUrl]: { tree: { sha: tree } },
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
function passes(evidence) {
  return mergeGatePasses(evidence.pr, sha, evidence.local, evidence.trees);
}
test("REST reader paginates PRs, checks and statuses and retains exact source gates", () => {
  const { api, calls } = fixture();
  const evidence = readReleaseEvidence(repo, sha, api);
  assert.equal(passes(evidence), true);
  assert.equal(evidence.number, 185);
  assert.equal(calls.filter((call) => call.options?.paginate).length, 3);
  assert.equal(evidence.pr.headRefOid, head);
});
test("REST reader rejects unassociated, unmerged, wrong-base and wrong-merge PRs", () => {
  for (const candidate of [
    null,
    { ...pull, merged_at: null },
    { ...pull, base: { ref: "other" } },
    { ...pull, merge_commit_sha: head },
    { ...pull, head: { sha: "bad" } },
  ]) {
    const { api } = fixture({ [pullsUrl]: [[candidate].filter(Boolean)] });
    assert.throws(() => readReleaseEvidence(repo, sha, api), /merged main PR/);
  }
});
test("foreign app or head checks cannot satisfy release gates", () => {
  for (const change of [{ head_sha: sha }, { app: { slug: "other-app" } }]) {
    const { api } = fixture({ [checksUrl]: [{ check_runs: checks.map((check) => ({ ...check, ...change })) }] });
    assert.equal(passes(readReleaseEvidence(repo, sha, api)), false);
  }
});
test("REST pending reruns, newer failures, stale statuses and tree mismatches block release", () => {
  for (const change of [
    { status: "queued", conclusion: null, started_at: null },
    { status: "in_progress", conclusion: null },
    { status: "completed", conclusion: "failure", started_at: "2026-11-08T01:00:00Z" },
  ]) {
    const { api } = fixture({ [checksUrl]: [{ check_runs: [...checks, { ...checks[0], id: 9, ...change }] }] });
    assert.equal(passes(readReleaseEvidence(repo, sha, api)), false);
  }
  assert.equal(passes(readReleaseEvidence(repo, sha, fixture({ [mergeUrl]: { tree: { sha: head } } }).api)), false);
  assert.throws(
    () =>
      readReleaseEvidence(
        repo,
        sha,
        fixture({ [statusUrl]: [{ sha, statuses: [{ context: "local/preflight", state: "success" }] }] }).api,
      ),
    /status.*SHA/,
  );
});
test("REST calls use explicit GET pagination and never invoke GraphQL", () => {
  let seen;
  const run = (command, args) => {
    seen = { command, args };
    return { status: 0, stdout: "[[],[]]" };
  };
  assert.deepEqual(ghApi("repos/owner/repo/commits", { paginate: true }, run), [[], []]);
  assert.deepEqual(seen, {
    command: "gh",
    args: ["api", "--method", "GET", "--paginate", "--slurp", "repos/owner/repo/commits"],
  });
});
test("API errors retain bounded diagnostics with tokens redacted", () => {
  const run = () => ({
    status: 1,
    stderr:
      "Resource not accessible by integration github_pat_sensitive_value\nAuthorization: Bearer hidden\n" +
      "x".repeat(2000),
  });
  assert.throws(
    () => ghApi("repos/owner/repo/commits", {}, run),
    (error) => {
      assert.match(error.message, /Resource not accessible by integration/);
      assert.doesNotMatch(error.message, /sensitive_value|Bearer hidden/);
      assert.ok(error.message.length < 1300);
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

test("a cancelled rerun without a start time cannot reuse an older green check", () => {
  const cancelled = {
    ...checks[0],
    id: 9,
    status: "completed",
    conclusion: "cancelled",
    started_at: null,
    completed_at: "2026-11-08T01:00:00Z",
  };
  const { api } = fixture({ [checksUrl]: [{ check_runs: [...checks, cancelled] }] });
  assert.equal(passes(readReleaseEvidence(repo, sha, api)), false);
});
