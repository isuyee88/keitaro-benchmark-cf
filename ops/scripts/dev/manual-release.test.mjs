import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const release = await import("./manual-release.mjs").catch(() => ({}));
const sha = "c".repeat(40),
  head = "a".repeat(40),
  tree = "b".repeat(40);
const repo = "isuyee88/keitaro-benchmark-cf";
const dispatchId = "f7343320-4e60-4b18-9568-473f6e4c1990";
const proof = () => ({
  number: 279,
  pr: {
    state: "MERGED",
    baseRefName: "main",
    headRefOid: head,
    mergeCommit: { oid: sha },
    statusCheckRollup: ["verify", "drift", "preview-e2e"].map((name) => ({
      name,
      status: "COMPLETED",
      conclusion: "SUCCESS",
    })),
  },
  local: { sha: head, statuses: [{ context: "local/preflight", state: "success" }] },
  trees: { head: tree, merge: tree },
});
function fixture({ dirty = false, main = sha, evidence = proof(), watchStatus = 0 } = {}) {
  const calls = [];
  const invoke = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === "git") return { status: 0, stdout: args[0] === "status" ? (dirty ? " M file\n" : "") : sha + "\n" };
    if (args[0] === "workflow") return { status: 0, stdout: "" };
    if (args[0] === "run") return { status: watchStatus, stdout: "" };
    throw new Error("unexpected command");
  };
  const api = (path) =>
    path.includes("git/ref/heads/main")
      ? { object: { sha: main } }
      : {
          workflow_runs: [
            {
              id: 123,
              event: "workflow_dispatch",
              head_sha: sha,
              display_title: `deploy ${sha} ${dispatchId}`,
              path: ".github/workflows/deploy.yml",
              repository: { full_name: repo },
            },
          ],
        };
  return { calls, options: { invoke, api, evidence: () => evidence, id: () => dispatchId, sleep: async () => {} } };
}
test("manual release dispatches the shared protected workflow and waits for its result", async () => {
  const f = fixture();
  assert.equal(typeof release.manualRelease, "function");
  const result = await release.manualRelease(f.options);
  assert.equal(result.runId, 123);
  assert.deepEqual(
    f.calls.find((c) => c[1] === "workflow"),
    [
      "gh",
      "workflow",
      "run",
      "deploy.yml",
      "--repo",
      repo,
      "--ref",
      "main",
      "-f",
      `release_sha=${sha}`,
      "-f",
      `dispatch_id=${dispatchId}`,
    ],
  );
  assert.ok(f.calls.some((c) => c[1] === "run" && c.includes("--exit-status")));
  assert.ok(f.calls.every((c) => !c[0].includes("wrangler")));
});
for (const [name, patch] of [
  ["dirty checkout", { dirty: true }],
  ["stale local head", { main: "d".repeat(40) }],
  ["missing status", { evidence: { ...proof(), local: { sha: head, statuses: [] } } }],
  ["wrong source tree", { evidence: { ...proof(), trees: { head: tree, merge: "d".repeat(40) } } }],
]) {
  test(`blocks ${name} before dispatch`, async () => {
    const f = fixture(patch);
    assert.equal(typeof release.manualRelease, "function");
    await assert.rejects(release.manualRelease(f.options));
    assert.ok(!f.calls.some((c) => c[1] === "workflow"));
  });
}
test("cloud deploy or verification failure does not report manual release success", async () => {
  const f = fixture({ watchStatus: 1 });
  assert.equal(typeof release.manualRelease, "function");
  await assert.rejects(release.manualRelease(f.options), /failed/);
});
test("shared production migration must pass a real guard before apply", () => {
  assert.equal(typeof release.guardedMigration, "function");
  const calls = [];
  release.guardedMigration("staging", {
    env: {},
    runNode: (args) => calls.push(["node", ...args]),
    runWrangler: (args) => calls.push(["wrangler", ...args]),
  });
  assert.equal(calls[0][1], "ops/scripts/dev/expand-only-guard.mjs");
  assert.deepEqual(calls[1].slice(1), ["d1", "migrations", "apply", "--remote", "keitaro-benchmark-db"]);
});
test("guard rejection and mock evidence both prevent remote migration", () => {
  assert.equal(typeof release.guardedMigration, "function");
  let writes = 0;
  assert.throws(
    () =>
      release.guardedMigration("staging", {
        env: {},
        runNode: () => {
          throw new Error("blocked");
        },
        runWrangler: () => writes++,
      }),
    /blocked/,
  );
  assert.throws(
    () =>
      release.guardedMigration("staging", {
        env: { EOG_MOCK_APPLIED: "fake.json" },
        runNode: () => {},
        runWrangler: () => writes++,
      }),
    /mock/i,
  );
  assert.equal(writes, 0);
});
test("dispatch identity fails closed if main advances or a non-main workflow is selected", () => {
  assert.equal(typeof release.validateDispatch, "function");
  const env = {
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: sha,
    DISPATCH_RELEASE_SHA: sha,
  };
  assert.doesNotThrow(() => release.validateDispatch(env));
  assert.throws(() => release.validateDispatch({ ...env, DISPATCH_RELEASE_SHA: head }));
  assert.throws(() => release.validateDispatch({ ...env, GITHUB_REF: "refs/heads/feature" }));
});
test("manual entry no longer uploads shared Worker locally and workflow retains rollback", () => {
  const entry = readFileSync("ops/run.mjs", "utf8"),
    workflow = readFileSync(".github/workflows/deploy.yml", "utf8");
  assert.match(entry, /manualRelease/);
  assert.doesNotMatch(entry, /runArgs\(\["deploy"/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /validate-dispatch\.mjs/);
  assert.match(workflow, /prod-verify\.mjs/);
  assert.match(workflow, /wrangler rollback/);
});

test("submitted dispatch lookup may converge, but lookup failures never trigger a second dispatch", async () => {
  const f = fixture();
  let lookups = 0;
  let waits = 0;
  const api = (path) => {
    if (path.includes("git/ref/heads/main")) return f.options.api(path);
    lookups++;
    return lookups < 3 ? { workflow_runs: [] } : f.options.api(path);
  };
  const result = await release.manualRelease({ ...f.options, api, sleep: async () => waits++ });
  assert.equal(result.runId, 123);
  assert.equal(waits, 2);
  assert.equal(f.calls.filter((call) => call[1] === "workflow").length, 1);
  const pending = fixture();
  await assert.rejects(
    release.manualRelease({
      ...pending.options,
      api: (path) => (path.includes("git/ref/heads/main") ? pending.options.api(path) : { workflow_runs: [] }),
    }),
    /submitted.*timed out/,
  );
  assert.equal(pending.calls.filter((call) => call[1] === "workflow").length, 1);
});

test("malformed, ambiguous or wrong-head dispatch results cannot select an unrelated run", async () => {
  for (const shape of [null, {}, { workflow_runs: "wrong" }, "duplicate", "wrong-head", "wrong-repository"]) {
    const f = fixture();
    const api = (path) => {
      if (path.includes("git/ref/heads/main")) return f.options.api(path);
      const payload = f.options.api(path);
      if (shape === "duplicate") return { workflow_runs: [...payload.workflow_runs, ...payload.workflow_runs] };
      if (shape === "wrong-head")
        return { workflow_runs: payload.workflow_runs.map((run) => ({ ...run, head_sha: head })) };
      if (shape === "wrong-repository")
        return {
          workflow_runs: payload.workflow_runs.map((run) => ({ ...run, repository: { full_name: "other/repo" } })),
        };
      return shape;
    };
    await assert.rejects(release.manualRelease({ ...f.options, api }));
    assert.equal(f.calls.filter((call) => call[1] === "workflow").length, 1);
    assert.ok(!f.calls.some((call) => call[1] === "run"));
  }
});

test("invalid dispatch identity and git command failure block before dispatch", async () => {
  const f = fixture();
  await assert.rejects(release.manualRelease({ ...f.options, id: () => "not-an-id" }), /identity/);
  await assert.rejects(release.manualRelease({ ...f.options, invoke: () => ({ status: 1 }) }), /failed/);
  assert.ok(!f.calls.some((call) => call[1] === "workflow"));
});

test("preview migration remains isolated and unknown targets never run platform commands", () => {
  const calls = [];
  release.guardedMigration("preview", {
    runNode: () => assert.fail("production guard used for preview"),
    runWrangler: (args) => calls.push(args),
  });
  assert.deepEqual(calls, [
    ["d1", "migrations", "apply", "--remote", "PREVIEW_DB", "--config", "wrangler.preview-migrations.jsonc"],
  ]);
  assert.throws(
    () => release.guardedMigration("unknown", { runNode: () => {}, runWrangler: () => assert.fail() }),
    /Unknown/,
  );
  assert.doesNotThrow(() => release.validateDispatch({ GITHUB_EVENT_NAME: "push" }));
});
