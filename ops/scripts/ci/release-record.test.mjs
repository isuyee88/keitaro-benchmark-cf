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
const health = (extra = {}) => ({
  status: "ok",
  environment: "prod",
  db: "1.4.0",
  cloudflareVersion: { id: VERSION, tag: `gh-${"a".repeat(40)}` },
  ...extra,
});

describe("releaseFromCloudflare", () => {
  const tag = `gh-${"a".repeat(40)}`;
  const message = `commit=${"a".repeat(40)} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/123`;
  const deployment = snapshot({ id: DEPLOYMENT, versions: [{ version_id: VERSION, percentage: 100 }] });
  const version = (extra = {}) => ({
    id: VERSION,
    annotations: { "workers/tag": tag, "workers/message": message },
    ...extra,
  });

  it("records the exact active Cloudflare version and deployment metadata", () => {
    assert.deepEqual(call("releaseFromCloudflare", deployment, version(), { tag, message }), {
      deployment_id: DEPLOYMENT,
      version_id: VERSION,
      version_tag: tag,
      version_message: message,
    });
  });

  it("rejects a version that is not the sole active version", () => {
    for (const current of [
      snapshot({
        versions: [
          { version_id: VERSION, percentage: 50 },
          { version_id: NEXT, percentage: 50 },
        ],
      }),
      snapshot({ versions: [{ version_id: NEXT, percentage: 100 }] }),
    ]) {
      assert.throws(() => call("releaseFromCloudflare", current, version(), { tag, message }));
    }
  });

  it("rejects missing, malformed or mismatched version annotations", () => {
    for (const currentVersion of [
      undefined,
      {},
      version({ id: NEXT }),
      version({ annotations: { "workers/tag": "other", "workers/message": message } }),
      version({ annotations: { "workers/tag": tag, "workers/message": "other" } }),
      version({ annotations: { "workers/tag": tag } }),
    ]) {
      assert.throws(() => call("releaseFromCloudflare", deployment, currentVersion, { tag, message }));
    }
  });

  it("requires an exact release tag and provenance message", () => {
    for (const target of [undefined, {}, { tag }, { message }, { tag: "bad", message }]) {
      assert.throws(() => call("releaseFromCloudflare", deployment, version(), target));
    }
  });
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

describe("healthyRelease", () => {
  const expected = { versionId: VERSION, versionTag: `gh-${"a".repeat(40)}` };

  it("accepts a healthy response from the exact released version and tag", () => {
    assert.equal(call("healthyRelease", health(), expected), true);
  });

  it("rejects a stale edge response or incorrect version tag", () => {
    for (const metadata of [undefined, {}, { id: NEXT, tag: expected.versionTag }, { id: VERSION, tag: "wrong" }]) {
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
      { versionTag: expected.versionTag },
      { versionId: "", versionTag: "" },
      { versionId: "bad", versionTag: expected.versionTag },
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
