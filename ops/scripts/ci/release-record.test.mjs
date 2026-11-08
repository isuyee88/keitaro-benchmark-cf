import assert from "node:assert/strict";
import { describe, it } from "node:test";

// Missing exports are the intended RED signal before this new implementation exists.
const release = await import("./release-record.mjs").catch((error) => {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  return {};
});
const call = (name, ...args) => {
  assert.equal(typeof release[name], "function", `Missing release helper: ${name}`);
  return release[name](...args);
};
const DEPLOYMENT = "64c070cb-3672-48bc-a207-98ce47b2985b";
const VERSION = "0fe13790-0d71-4909-a34e-990b5f530757";
const NEXT = "31093f10-1234-4234-8234-a5e686804488";
const TIME = "2026-11-09T01:02:03.000Z";
const snapshot = (extra = {}) => ({ id: DEPLOYMENT, versions: [{ version_id: VERSION, percentage: 100 }], ...extra });
const options = { workerName: "keitaro-benchmark-cf", tag: "gh-abcdef123456" };
const event = (extra = {}) => ({
  type: "deploy",
  worker_name: options.workerName,
  worker_tag: options.tag,
  version_id: VERSION,
  ...extra,
});
const jsonl = (...events) => events.map((value) => JSON.stringify(value)).join("\n");
const health = (extra = {}) => ({
  status: "ok",
  environment: "prod",
  db: "1.4.0",
  cloudflareVersion: { id: VERSION, tag: options.tag },
  ...extra,
});

describe("activeDeployment", () => {
  it("returns the active deployment with only known fields and fresh objects", () => {
    const input = snapshot({ created_on: TIME, author_email: "private", annotations: { private: "secret" } });
    const result = call("activeDeployment", input);
    assert.deepEqual(result, {
      id: DEPLOYMENT,
      versions: [{ version_id: VERSION, percentage: 100 }],
      created_on: TIME,
    });
    assert.notEqual(result.versions, input.versions);
    assert.notEqual(result.versions[0], input.versions[0]);
  });

  it("accepts a zero-percent inactive version beside the single active version", () => {
    const input = snapshot({
      versions: [
        { version_id: NEXT, percentage: 0 },
        { version_id: VERSION, percentage: 100 },
      ],
    });
    assert.deepEqual(call("activeDeployment", input), {
      id: DEPLOYMENT,
      versions: [{ version_id: VERSION, percentage: 100 }],
    });
  });

  it("rejects split deployments instead of silently selecting a rollback target", () => {
    assert.throws(
      () =>
        call(
          "activeDeployment",
          snapshot({
            versions: [
              { version_id: VERSION, percentage: 50 },
              { version_id: NEXT, percentage: 50 },
            ],
          }),
        ),
      /single|100|split/i,
    );
  });

  it("rejects absent, empty, partial or malformed deployments", () => {
    for (const input of [
      undefined,
      null,
      {},
      snapshot({ versions: [] }),
      snapshot({ versions: null }),
      snapshot({ versions: [{ version_id: VERSION, percentage: 0 }] }),
      snapshot({ versions: [{ version_id: VERSION, percentage: 75 }] }),
      snapshot({ versions: [{ version_id: VERSION, percentage: "100" }] }),
      snapshot({ versions: [{ version_id: VERSION, percentage: Number.NaN }] }),
      snapshot({
        versions: [
          { version_id: VERSION, percentage: 100 },
          { version_id: NEXT, percentage: Number.NaN },
        ],
      }),
      snapshot({ versions: [{ version_id: VERSION, percentage: -1 }] }),
      snapshot({
        versions: [
          { version_id: "not-a-uuid", percentage: 0 },
          { version_id: VERSION, percentage: 100 },
        ],
      }),
      snapshot({ versions: [null] }),
    ]) {
      assert.throws(() => call("activeDeployment", input));
    }
  });

  it("rejects invalid identifiers before they can reach a rollback command", () => {
    for (const input of [
      snapshot({ id: "not-a-uuid" }),
      snapshot({ id: `${DEPLOYMENT}\nversion_id=attack` }),
      snapshot({ versions: [{ version_id: "$(bad-command)", percentage: 100 }] }),
    ]) {
      assert.throws(() => call("activeDeployment", input), /id|UUID|version/i);
    }
  });
});

describe("deployEventFromJsonl", () => {
  it("selects the last matching deployment and excludes raw session data", () => {
    const text = jsonl(
      { type: "wrangler-session", log_file_path: "private", env: { secret: "private" } },
      event(),
      event({ version_id: NEXT, timestamp: TIME, targets: ["https://example.workers.dev"], extra: "private" }),
    );
    assert.deepEqual(call("deployEventFromJsonl", text, options), {
      worker_name: options.workerName,
      worker_tag: options.tag,
      version_id: NEXT,
      timestamp: TIME,
      targets: ["https://example.workers.dev"],
    });
  });

  it("ignores unrelated event types, other workers and tags", () => {
    const text = jsonl(
      event(),
      event({ type: "version-upload", version_id: NEXT }),
      event({ worker_name: "other", version_id: NEXT }),
      event({ worker_tag: "other", version_id: NEXT }),
    );
    assert.equal(call("deployEventFromJsonl", `\n${text}\r\n\n`, options).version_id, VERSION);
  });

  it("rejects missing or invalid matching deployment events", () => {
    for (const text of [
      "",
      jsonl({ type: "wrangler-session" }),
      jsonl(event({ worker_tag: "wrong" })),
      jsonl(event({ version_id: "not-a-uuid" })),
    ]) {
      assert.throws(() => call("deployEventFromJsonl", text, options));
    }
  });

  it("rejects malformed JSON rather than misreading human CLI output", () => {
    assert.throws(() => call("deployEventFromJsonl", `${jsonl(event())}\nnot-json`, options));
  });

  it("requires nonempty worker and version-tag selectors", () => {
    for (const opts of [
      undefined,
      {},
      { workerName: "", tag: options.tag },
      { workerName: options.workerName, tag: "" },
    ]) {
      assert.throws(() => call("deployEventFromJsonl", jsonl(event()), opts));
    }
  });

  it("does not share the source targets array", () => {
    const result = call("deployEventFromJsonl", jsonl(event({ targets: ["https://example.workers.dev"] })), options);
    assert.deepEqual(result.targets, ["https://example.workers.dev"]);
  });
});

describe("healthyRelease", () => {
  const expected = { versionId: VERSION, versionTag: options.tag };

  it("accepts a healthy response from the exact released version and tag", () => {
    assert.equal(call("healthyRelease", health(), expected), true);
  });

  it("rejects a stale edge response or incorrect version tag", () => {
    for (const metadata of [undefined, {}, { id: NEXT, tag: options.tag }, { id: VERSION, tag: "wrong" }]) {
      assert.equal(call("healthyRelease", health({ cloudflareVersion: metadata }), expected), false);
    }
  });

  it("rejects database errors and malformed health even when version matches", () => {
    for (const body of [
      null,
      undefined,
      {},
      health({ db: "" }),
      health({ db: " " }),
      health({ db: null }),
      health({ db: "unreachable" }),
      health({ db: "missing-schema-version" }),
      health({ status: "degraded" }),
      health({ environment: "preview" }),
    ]) {
      assert.equal(call("healthyRelease", body, expected), false);
    }
  });

  it("retains ordinary health checks when no version target was supplied", () => {
    assert.equal(call("healthyRelease", health({ cloudflareVersion: undefined })), true);
    assert.equal(call("healthyRelease", health(), {}), false);
    assert.equal(call("healthyRelease", health({ db: "unreachable" })), false);
  });

  it("fails closed for partial or malformed expected version identities", () => {
    for (const target of [
      { versionId: VERSION },
      { versionTag: options.tag },
      { versionId: "", versionTag: "" },
      { versionId: "bad", versionTag: options.tag },
    ]) {
      assert.equal(call("healthyRelease", health(), target), false);
    }
  });
});

describe("failedDeploymentRecovery", () => {
  const tag = `gh-${"a".repeat(40)}`;
  const current = () => snapshot({ id: NEXT, versions: [{ version_id: NEXT, percentage: 100 }] });
  const details = (extra = {}) => ({ id: NEXT, annotations: { "workers/tag": tag }, ...extra });

  it("does not roll back when the previous version is still active", () => {
    const result = call("failedDeploymentRecovery", snapshot(), snapshot({ id: NEXT }), undefined, tag);
    assert.equal(result.action, "none");
    assert.equal(result.current_version_id, VERSION);
    assert.equal(result.current_deployment_id, NEXT);
    assert.equal(result.previous_version_id, VERSION);
    assert.equal(result.rollback_version_id, undefined);
  });

  it("authorizes an exact rollback only for the matching active version and release tag", () => {
    const result = call("failedDeploymentRecovery", snapshot(), current(), details(), tag);
    assert.equal(result.action, "rollback");
    assert.equal(result.current_version_id, NEXT);
    assert.equal(result.current_version_tag, tag);
    assert.equal(result.rollback_version_id, VERSION);
    assert.equal(result.previous_deployment_id, DEPLOYMENT);
  });

  it("requires manual recovery for missing or mismatched version identity and tag", () => {
    for (const version of [
      undefined,
      {},
      details({ id: VERSION }),
      details({ annotations: {} }),
      details({ annotations: { "workers/tag": "another-release" } }),
    ]) {
      const result = call("failedDeploymentRecovery", snapshot(), current(), version, tag);
      assert.equal(result.action, "manual");
      assert.equal(result.current_version_id, NEXT);
      assert.equal(result.rollback_version_id, undefined);
    }
  });

  it("refuses split traffic while retaining safe snapshot evidence", () => {
    const split = snapshot({
      versions: [
        { version_id: VERSION, percentage: 50 },
        { version_id: NEXT, percentage: 50 },
      ],
    });
    const result = call("failedDeploymentRecovery", snapshot(), split, details(), tag);
    assert.equal(result.action, "manual");
    assert.equal(result.current_deployment_id, DEPLOYMENT);
    assert.deepEqual(result.current_versions, split.versions);
    assert.notEqual(result.current_versions, split.versions);
    assert.equal(result.rollback_version_id, undefined);
  });

  it("fails closed when no trustworthy active deployment can be read", () => {
    for (const current of [undefined, null, {}, snapshot({ id: "bad" }), snapshot({ versions: [] })]) {
      const result = call("failedDeploymentRecovery", snapshot(), current, details(), tag);
      assert.equal(result.action, "manual");
      assert.equal(result.rollback_version_id, undefined);
    }
  });

  it("excludes unknown metadata and unsafe identifiers from recovery evidence", () => {
    const result = call(
      "failedDeploymentRecovery",
      snapshot(),
      snapshot({ id: "bad\nunsafe=value", secret: "private" }),
      details(),
      tag,
    );
    assert.equal(result.action, "manual");
    assert.equal(result.current_deployment_id, null);
    assert.equal(JSON.stringify(result).includes("private"), false);
    assert.equal(JSON.stringify(result).includes("unsafe"), false);
  });

  it("requires a valid previous snapshot and complete release SHA tag", () => {
    assert.throws(() => call("failedDeploymentRecovery", {}, current(), details(), tag));
    for (const invalidTag of [undefined, "", "gh-short", `${tag}\nunsafe=value`]) {
      assert.throws(() => call("failedDeploymentRecovery", snapshot(), current(), details(), invalidTag));
    }
  });
});
