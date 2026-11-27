import { JourneyFailure } from "./shared-flow-stage-journey.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

test("CLI completes cleanup before exiting despite retained runtime handles", () => {
  const moduleUrl = new URL("./shared-flow-stage.mjs", import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import * as stage from ${JSON.stringify(moduleUrl)};
    setInterval(() => {}, 1000);
    await stage.runSharedFlowStageCli(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
      process.stdout.write('cleanup-complete');
    });
  `,
    ],
    { encoding: "utf8", timeout: 5000, windowsHide: true },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "cleanup-complete");
});

test("CLI fails and redacts cleanup errors despite retained runtime handles", () => {
  const moduleUrl = new URL("./shared-flow-stage.mjs", import.meta.url).href;
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    import * as stage from ${JSON.stringify(moduleUrl)};
    setInterval(() => {}, 1000);
    await stage.runSharedFlowStageCli(async () => { throw Error('private-cleanup-token'); });
  `,
    ],
    { encoding: "utf8", timeout: 5000, windowsHide: true },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /\[shared-flow-stage\] FAIL stage_unavailable/);
  assert.doesNotMatch(result.stderr, /private-cleanup-token/);
});

const stage = await import("./shared-flow-stage.mjs").catch((error) => {
  if (error.code === "ERR_MODULE_NOT_FOUND" && error.url?.endsWith("/shared-flow-stage.mjs")) return {};
  throw error;
});
const head = "a".repeat(40);
const tree = "b".repeat(40);
const base = "http://127.0.0.1:8816";
const runId = "12345678-1234-4234-8234-123456789abc";
const identity = { head, tree, base, runId };
const config = {
  name: "keitaro-benchmark-cf",
  d1_databases: [{ binding: "DB", database_id: "db-id" }],
  kv_namespaces: [{ binding: "CACHE", id: "kv-id" }],
  analytics_engine_datasets: [{ binding: "CLICK_AE", dataset: "clicks" }],
};
const remote = {
  ...config,
  vars: { ENVIRONMENT: "prod" },
  ...Object.fromEntries(
    ["d1_databases", "kv_namespaces", "analytics_engine_datasets"].map((key) => [
      key,
      config[key].map((record) => ({ ...record, remote: true })),
    ]),
  ),
};

test("stage requires a local origin and explicit source and journal identities", () => {
  const env = {
    LOCAL_STAGE_BASE_URL: base,
    LOCAL_STAGE_HEAD: head,
    LOCAL_STAGE_TREE: tree,
    LOCAL_STAGE_EVIDENCE_FILE: "evidence.json",
    B2B_STAGE_RUN_ID: runId,
    B2B_STAGE_CREDENTIAL_FILE: ".dev.vars",
  };
  assert.deepEqual(stage.stageOptions(env), {
    ...identity,
    evidenceFile: "evidence.json",
    credentialsFile: ".dev.vars",
  });
  for (const patch of [
    { LOCAL_STAGE_BASE_URL: "http://127.0.0.1:8816/api" },
    { LOCAL_STAGE_BASE_URL: "http://127.0.0.1:8816@elsewhere.test/" },
    { LOCAL_STAGE_BASE_URL: "https://p.isuyee.com:8816" },
    { LOCAL_STAGE_HEAD: "a" },
    { LOCAL_STAGE_FIXTURE: "{}" },
    { B2B_STAGE_RUN_ID: "../somewhere" },
  ])
    assert.throws(() => stage.stageOptions({ ...env, ...patch }), /stage_inputs/);
});

test("every configured remote binding must preserve its identity and be remote", () => {
  assert.doesNotThrow(() => stage.verifyBindings(config, remote));
  for (const patch of [
    { vars: { ENVIRONMENT: "local" } },
    { d1_databases: [{ ...remote.d1_databases[0], database_id: "another" }] },
    { kv_namespaces: [{ ...remote.kv_namespaces[0], remote: false }] },
    { analytics_engine_datasets: [] },
    { analytics_engine_datasets: [...remote.analytics_engine_datasets, ...remote.analytics_engine_datasets] },
  ])
    assert.throws(() => stage.verifyBindings(config, { ...remote, ...patch }), /stage_bindings/);
});

function temp(t) {
  const root = mkdtempSync(join(tmpdir(), "b2b-stage-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("write intent survives an unknown result and blocks another run before I/O", async (t) => {
  const root = temp(t);
  const journal = stage.openJournal(root, identity);
  let calls = 0;
  await assert.rejects(
    journal.effect("create-offer", async () => {
      calls++;
      assert.ok(existsSync(join(root, runId, "create-offer.pending.json")));
      throw Error("credentials must stay private");
    }),
    /create-offer/,
  );
  assert.equal(calls, 1);
  journal.close();
  assert.throws(() => stage.openJournal(root, identity), /journal_unresolved/);
  assert.throws(
    () => stage.openJournal(root, { ...identity, runId: "87654321-1234-4234-8234-123456789abc" }),
    /journal_unresolved/,
  );
  assert.doesNotMatch(readFileSync(join(root, runId, "create-offer.pending.json"), "utf8"), /credentials/);
});

test("completed effects retain minimal identifiers and a run ID is one-use", async (t) => {
  const root = temp(t);
  const journal = stage.openJournal(root, identity);
  assert.deepEqual(await journal.effect("create-offer", async () => ({ offerId: "14" })), { offerId: "14" });
  assert.deepEqual(JSON.parse(readFileSync(join(root, runId, "create-offer.done.json"), "utf8")), { offerId: "14" });
  assert.throws(() => stage.openJournal(root, identity), /journal_locked/);
  journal.close();
  assert.throws(() => stage.openJournal(root, identity), /journal_used/);
});

test("stage CLI rejects missing provenance without emitting credentials or evidence", () => {
  const script = new URL("./shared-flow-stage.mjs", import.meta.url);
  const result = spawnSync(process.execPath, [decodeURIComponent(script.pathname).replace(/^\/(?=[A-Za-z]:)/, "")], {
    env: { ...process.env, LOCAL_STAGE_HEAD: "untrusted-secret", B2B_STAGE_CREDENTIAL_FILE: "irrelevant-secret" },
    encoding: "utf8",
    timeout: 15_000,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /stage_inputs/);
  assert.doesNotMatch(result.stderr + result.stdout, /(?:untrusted|irrelevant)-secret/);
});

test("journal archives safe failure phases without overwriting completion records", async (t) => {
  const root = temp(t);
  const journal = stage.openJournal(root, identity);
  try {
    await assert.rejects(
      journal.effect("failed-action", async () => {
        throw new JourneyFailure("private-token", 503);
      }),
    );
    const failure = (step) => JSON.parse(readFileSync(join(root, runId, `${step}.failure.json`), "utf8"));
    assert.equal(failure("failed-action").phase, "effect_action");
    assert.equal(typeof failure("failed-action").elapsedMs, "number");
    assert.doesNotMatch(JSON.stringify(failure("failed-action")), /private-token/);
    assert.equal(failure("failed-action").status, undefined);
    await assert.rejects(
      journal.effect("failed-completion", async () => {
        mkdirSync(join(root, runId, "failed-completion.done.json"));
        return { id: "1" };
      }),
    );
    assert.equal(failure("failed-completion").phase, "journal_done_write");
  } finally {
    journal.close();
  }
});
