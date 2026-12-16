import { digest } from "./local-upload-confirmation-evidence.mjs";
import { JourneyFailure } from "./shared-flow-stage-journey.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
    { encoding: "utf8", timeout: 20000, windowsHide: true },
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
    { encoding: "utf8", timeout: 20000, windowsHide: true },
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

async function reconciliationFixture(t) {
  const root = temp(t);
  const journal = stage.openJournal(root, identity);
  for (const [suffix, label, id] of [
    ["offer", "O", "126"],
    ["campaign-a", "A", "45"],
    ["campaign-b", "B", "46"],
  ]) {
    await journal.effect(`create-${suffix}`, async () => ({ id }), { name: `B2b-stage-${runId} ${label}` });
  }
  await assert.rejects(
    journal.effect(
      "create-flow-f",
      async () => {
        throw Error("unknown reply");
      },
      {
        name: `B2b-stage-${runId} F`,
        campaignId: "45",
        offerId: "126",
      },
    ),
  );
  journal.close();
  const directory = join(root, runId);
  const originalFiles = Object.fromEntries(
    [
      "run.json",
      "create-offer.pending.json",
      "create-offer.done.json",
      "create-campaign-a.pending.json",
      "create-campaign-a.done.json",
      "create-campaign-b.pending.json",
      "create-campaign-b.done.json",
      "create-flow-f.pending.json",
    ].map((file) => [file, digest(readFileSync(join(directory, file)))]),
  );
  const pending = JSON.parse(readFileSync(join(directory, "create-flow-f.pending.json"), "utf8"));
  const created = new Date(Date.parse(pending.startedAt) + 1_000).toISOString();
  const published = new Date(Date.parse(pending.startedAt) + 2_000).toISOString();
  const observedAt = new Date(Date.parse(pending.startedAt) + 3_000).toISOString();
  const row = {
    id: 64,
    name: pending.name,
    campaign_id: "45",
    offer_id: "126",
    state: "active",
    schema_revision: runId,
    runtime_revision: "c".repeat(32),
  };
  const evidence = {
    version: 1,
    kind: "read-only-interrupted-stage-observation",
    runId,
    sourceHead: head,
    originalFiles,
    observedAt,
    queries: [
      `SELECT id,name,campaign_id,state,offer_id,schema_revision,runtime_revision FROM flows WHERE name='${pending.name}'`,
      "SELECT campaign_id,flow_id,weight,position,is_default,state,collect_clicks FROM campaign_flows WHERE flow_id='64'",
      "SELECT flow_id,landing_id,offer_id,weight,position FROM flow_schema_rows WHERE flow_id=64",
      "SELECT flow_id,offer_id,weight,position FROM flow_offer_pool WHERE flow_id=64",
      "SELECT flow_id,landing_id,weight,position FROM flow_landing_pool WHERE flow_id=64",
      "SELECT request_id,flow_id,created_at,json_extract(response_json,'$.ok') AS response_ok,json_extract(response_json,'$.row.id') AS response_id,json_extract(response_json,'$.row.name') AS response_name,json_extract(response_json,'$.row.offer_id') AS response_offer_id FROM flow_creation_receipts WHERE flow_id=64",
      "SELECT id,name,state FROM campaigns WHERE id IN (45,46)",
      "SELECT id,name FROM offers WHERE id=126",
      "SELECT campaign_id,generation,published_generation,suppressed,published_at FROM flow_campaign_publications WHERE campaign_id IN ('45','46')",
    ],
    results: [
      [row],
      [
        {
          campaign_id: "45",
          flow_id: "64",
          weight: 100,
          position: 0,
          is_default: 0,
          state: "active",
          collect_clicks: 1,
        },
      ],
      [],
      [],
      [],
      [
        {
          request_id: runId,
          flow_id: 64,
          created_at: created,
          response_ok: 1,
          response_id: "64",
          response_name: pending.name,
          response_offer_id: "126",
        },
      ],
      [
        { id: 45, name: `B2b-stage-${runId} A`, state: "inactive" },
        { id: 46, name: `B2b-stage-${runId} B`, state: "inactive" },
      ],
      [{ id: 126, name: `B2b-stage-${runId} O` }],
      [
        { campaign_id: "45", generation: 6, published_generation: 6, suppressed: 0, published_at: published },
        { campaign_id: "46", generation: 1, published_generation: 1, suppressed: 0, published_at: created },
      ],
    ].map((results) => ({ results, success: true, meta: { changed_db: false, rows_written: 0 } })),
  };
  const verifyTree = (commit) => (commit === head ? tree : "");
  const options = { verifyTree, now: () => new Date(Date.parse(observedAt) + 1_000).toISOString() };
  const record = (input = evidence, overrides = {}) => {
    const bytes = Buffer.from(JSON.stringify(input));
    return stage.reconcileCreateFlow(
      root,
      { runId, bytes, expectedEvidenceSha256: digest(bytes), confirmedBy: "local-operator", ...overrides },
      options,
    );
  };
  const next = () => stage.openJournal(root, { ...identity, runId: "87654321-1234-4234-8234-123456789abc" }, options);
  return { root, directory, options, record, next, originalFiles, evidence };
}

test("only exact confirmation unlocks a fresh sample while prior journal bytes stay unchanged", async (t) => {
  const { root, directory, options, record, next, originalFiles } = await reconciliationFixture(t);
  assert.throws(next, /journal_unresolved/);
  assert.equal(record().disposition, "committed-run-failed");
  assert.throws(() => stage.openJournal(root, identity, options), /journal_used/);
  assert.throws(record, /reconciliation_exists/);
  for (const [file, sha] of Object.entries(originalFiles))
    assert.equal(digest(readFileSync(join(directory, file))), sha);
  assert.equal(existsSync(join(directory, "create-flow-f.done.json")), false);
  next().close();
});

test("confirmation refuses disordered evidence, cross-run claims, altered hashes and unsafe paths", async (t) => {
  const { record, next, evidence } = await reconciliationFixture(t);
  for (const [input, overrides] of [
    [{ ...evidence, queries: evidence.queries.toReversed() }, {}],
    [{ ...evidence, runId: "87654321-1234-4234-8234-123456789abc" }, {}],
    [evidence, { expectedEvidenceSha256: "0".repeat(64) }],
    [evidence, { runId: "../outside" }],
    [{ ...evidence, results: evidence.results.map((r, i) => (i === 1 ? { ...r, results: [] } : r)) }, {}],
  ])
    assert.throws(() => record(input, overrides), /reconciliation_/);
  assert.throws(next, /journal_unresolved/);
});

test("a sealed observation with tampered originals, extra pending or a done marker still blocks", async (t) => {
  for (const [file, value] of [
    ["create-flow-f.reconciliation-raw.json", "{}"],
    ["create-flow-s.pending.json", "{}"],
    ["create-flow-f.done.json", "{}"],
    ["create-offer.done.json", "{}"],
  ]) {
    const { directory, record, next } = await reconciliationFixture(t);
    record();
    writeFileSync(join(directory, file), value);
    assert.throws(next, /journal_unresolved/);
  }
});

test("run readback failure archives only approved phases and bounded numeric fields", (t) => {
  const root = temp(t);
  let sequence = 0;
  const record = (error) => {
    const sample = runId.slice(0, -1) + ++sequence;
    const journal = stage.openJournal(root, { ...identity, runId: sample });
    try {
      journal.recordFailure(error, performance.now());
      const file = join(root, sample, "run.failure.json");
      const { elapsedMs, ...details } = JSON.parse(readFileSync(file, "utf8"));
      assert.ok(Number.isInteger(elapsedMs) && elapsedMs >= 0);
      return details;
    } finally {
      journal.close();
    }
  };
  assert.deepEqual(
    record(
      Object.assign(new JourneyFailure("click_readback_not_visible", 200), {
        attempts: 36,
        readbackElapsedMs: 179_000,
        rowCount: 12,
        responseBody: "private-body",
        url: "private-url",
      }),
    ),
    { phase: "click_readback_not_visible", status: 200, attempts: 36, readbackElapsedMs: 179_000, rowCount: 12 },
  );
  assert.deepEqual(
    record(
      Object.assign(new JourneyFailure("conversion_readback_http", 600), {
        attempts: 37,
        readbackElapsedMs: -1,
        rowCount: "private-value",
      }),
    ),
    { phase: "conversion_readback_http" },
  );
  assert.deepEqual(
    record(
      Object.assign(new JourneyFailure("click_readback_private-url", 200), {
        attempts: 2,
        readbackElapsedMs: 5_000,
        rowCount: 0,
      }),
    ),
    { phase: "stage_unavailable" },
  );
});

test("late failure retains safe readback and denied request summaries", (t) => {
  const root = temp(t);
  const journal = stage.openJournal(root, identity);
  try {
    const metrics = { attempts: 1, readbackElapsedMs: 14, status: 200, rowCount: 1, url: "private-url" };
    journal.recordReadback("conversion", metrics);
    journal.recordReadback("click", { ...metrics, attempts: 4 });
    journal.recordReadback("private-category", metrics);
    journal.recordBrowserDenial("local_api_read");
    journal.recordBrowserDenial("local_api_read");
    journal.recordBrowserDenial("private-url");
    journal.recordFailure(new JourneyFailure("browser_request_scope"), performance.now());
    const { elapsedMs, ...details } = JSON.parse(readFileSync(join(root, runId, "run.failure.json"), "utf8"));
    assert.ok(Number.isInteger(elapsedMs));
    assert.deepEqual(details, {
      phase: "browser_request_scope",
      browserDenied: { local_api_read: 2 },
      attributionReadback: {
        conversion: { attempts: 1, readbackElapsedMs: 14, status: 200, rowCount: 1 },
        click: { attempts: 4, readbackElapsedMs: 14, status: 200, rowCount: 1 },
      },
    });
  } finally {
    journal.close();
  }
});

test("stage records cleanup failures and preserves the journey failure when both fail", async () => {
  for (const primary of [undefined, new JourneyFailure("stage_bindings_changed")]) {
    for (const [index, phase] of ["stage_browser_close", "stage_server_close", "stage_journal_close"].entries()) {
      const attempted = [];
      const expected = primary?.message ?? phase;
      const close = () => {
        attempted.push("close");
        if (attempted.length === index + 1) throw Error("private cleanup details");
      };
      await assert.rejects(
        stage.finishSharedFlowStage({
          async run() {
            if (primary) throw primary;
          },
          async publish() {
            assert.fail("failed stage must not publish evidence");
          },
          closeBrowser: close,
          closeServer: close,
          closeJournal: close,
          recordFailure(error) {
            assert.equal(error.message, expected);
            attempted.push("record");
          },
        }),
        { message: expected },
      );
      assert.deepEqual(attempted, ["close", "close", "close", "record"]);
    }
  }
});
