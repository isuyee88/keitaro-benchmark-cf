import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

const lifecycle = await import("./progression-capture-release.mjs").catch((error) => {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  return {};
});
const call = (name, ...args) => {
  assert.equal(typeof lifecycle[name], "function", `Missing capture release helper: ${name}`);
  return lifecycle[name](...args);
};
const DEPLOYMENT = "22222222-2222-4222-8222-222222222222";
const VERSION = "11111111-1111-4111-8111-111111111111";
const NEXT = "44444444-4444-4444-8444-444444444444";
const DATABASE = "3f392432-adad-40b5-8203-d2ee2c8e7c0b";
const TAG = `gh-${"a".repeat(40)}`;
const MESSAGE = `commit=${"a".repeat(40)} run=https://github.com/isuyee88/keitaro-benchmark-cf/actions/runs/123`;
const target = { databaseId: DATABASE, workerName: "keitaro-benchmark-cf" };
const config = {
  name: target.workerName,
  d1_databases: [{ binding: "DB", database_name: "keitaro-benchmark-db", database_id: DATABASE }],
};
const deployment = { id: DEPLOYMENT, versions: [{ version_id: VERSION, percentage: 100 }] };
const version = { id: VERSION, annotations: { "workers/tag": TAG, "workers/message": MESSAGE } };
const health = { status: "ok", environment: "prod", db: "1.4.0", cloudflareVersion: { id: VERSION, tag: TAG } };
const proof = { deployment, version, expectedTag: TAG, expectedMessage: MESSAGE, health };
const options = { tag: TAG, message: MESSAGE, base: "https://p.isuyee.com" };

function fixture() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations")
    .filter((file) => file.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(`migrations/${file}`, "utf8"));
  }
  const calls = [];
  const run = async (args) => {
    calls.push(args);
    if (args[0] === "deployments") return structuredClone(deployment);
    if (args[0] === "versions") return structuredClone(version);
    assert.deepEqual(args.slice(0, 5), ["d1", "execute", DATABASE, "--remote", "--json"]);
    assert.equal(args[5], "--command");
    const sql = args[6];
    if (/^SELECT/i.test(sql)) return [{ success: true, results: db.prepare(sql).all() }];
    db.exec(sql);
    return [{ success: true, results: [] }];
  };
  return { db, calls, run, fetchHealth: async () => structuredClone(health) };
}

function failureFixture({ fail }) {
  const f = fixture();
  const diagnostics = [];
  let statuses = 0;
  const run = async (args) => {
    if (args[0] === "deployments" && ++statuses === 2 && fail === "changed") return { ...deployment, id: NEXT };
    if (args[0] === "versions" && ["metadata", "timeout", "nonzero", "invalid-json"].includes(fail)) {
      if (fail === "metadata") throw new Error("secret payload must not escape");
      if (fail === "timeout")
        throw Object.assign(new Error("Cloudflare command failed; raw output withheld"), {
          code: "ETIMEDOUT",
          exitCode: 124,
        });
      if (fail === "nonzero")
        throw Object.assign(new Error("Cloudflare command failed; raw output withheld"), {
          code: "SNAPSHOT_REJECTED",
          exitCode: 1,
        });
      throw new Error("Cloudflare JSON evidence unavailable; raw output withheld");
    }
    if (args[0] === "d1" && args[6].startsWith("UPDATE") && fail === "cleanup_unknown")
      throw new Error("unknown revoke");
    if (args[0] === "d1" && args[6].startsWith("INSERT") && ["insert_unknown", "cleanup_unknown"].includes(fail)) {
      await f.run(args);
      throw new Error("write committed but network timed out");
    }
    if (args[0] === "d1" && args[6].startsWith("SELECT id") && fail === "readback_unknown") return [];
    return f.run(args);
  };
  const io = {
    run,
    fetchHealth: fail === "health" ? async () => ({ ...health, db: "unreachable" }) : f.fetchHealth,
    writeDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
  };
  return { f, io, diagnostics };
}

describe("progression release registry lifecycle", () => {
  // local-deploy.test.mjs executes closure/admission/rollback ordering with injected IO.
  it("admits explicit local provenance against actual version metadata without enabling scopes", async () => {
    const message = `commit=${"a".repeat(40)} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/309 release=55555555-5555-4555-8555-555555555555`;
    const f = fixture();
    const run = async (args) =>
      args[0] === "versions"
        ? { ...version, annotations: { "workers/tag": TAG, "workers/message": message } }
        : f.run(args);
    try {
      await call("registerCaptureRelease", target, { ...options, message }, { ...f, run });
      assert.equal(
        f.db.prepare("SELECT release_message FROM progression_capture_deployments WHERE revoked_at IS NULL").get()
          .release_message,
        message,
      );
      assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs").get().n, 0);
    } finally {
      f.db.close();
    }
  });

  it("requires the configured production Worker and D1 binding before invoking Wrangler", () => {
    assert.deepEqual(call("captureReleaseTarget", config), target);
    for (const invalid of [
      {},
      { ...config, name: "other" },
      { ...config, d1_databases: [] },
      { ...config, d1_databases: [{ ...config.d1_databases[0], database_id: "placeholder" }] },
      { ...config, d1_databases: [{ ...config.d1_databases[0], database_name: "other" }] },
    ]) {
      assert.throws(() => call("captureReleaseTarget", invalid));
    }
  });

  it("admits an exact verified release without enabling any capture scope", async () => {
    const f = fixture();
    try {
      await call("registerCaptureRelease", target, options, f);
      assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs").get().n, 0);
      assert.deepEqual(
        {
          ...f.db
            .prepare("SELECT id,worker_version_id,worker_version_tag,revoked_at FROM progression_capture_deployments")
            .get(),
        },
        { id: DEPLOYMENT, worker_version_id: VERSION, worker_version_tag: TAG, revoked_at: null },
      );
      assert.equal(f.calls.filter((args) => args[0] === "deployments").length, 2);
    } finally {
      f.db.close();
    }
  });

  it("closes active epochs in the same D1 transaction before a release or rollback", async () => {
    const f = fixture();
    try {
      await call("registerCaptureRelease", target, options, f);
      f.db.exec(`INSERT INTO progression_capture_epochs(generation,resource_role,campaign_id,flow_id,deployment_id)
        VALUES('business:33333333-3333-4333-8333-333333333333','production','1','2','${DEPLOYMENT}')`);
      await call("revokeCaptureRelease", target, f.run);
      assert.equal(
        f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_deployments WHERE revoked_at IS NULL").get().n,
        0,
      );
      assert.equal(
        f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs WHERE disabled_at IS NULL").get().n,
        0,
      );
    } finally {
      f.db.close();
    }
  });

  it("never revives the old deployment record after rollback or a retry", async () => {
    const f = fixture();
    try {
      await call("registerCaptureRelease", target, options, f);
      await call("revokeCaptureRelease", target, f.run);
      await assert.rejects(() => call("registerCaptureRelease", target, options, f));
      assert.equal(
        f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_deployments WHERE revoked_at IS NULL").get().n,
        0,
      );
    } finally {
      f.db.close();
    }
  });

  it("admits a rollback only under a new verified deployment identity while old epochs remain closed", async () => {
    const f = fixture();
    try {
      await call("registerCaptureRelease", target, options, f);
      f.db.exec(`INSERT INTO progression_capture_epochs(generation,resource_role,campaign_id,flow_id,deployment_id)
        VALUES('business:33333333-3333-4333-8333-333333333333','production','1','2','${DEPLOYMENT}')`);
      await call("revokeCaptureRelease", target, f.run);
      const run = async (args) => (args[0] === "deployments" ? { ...deployment, id: NEXT } : f.run(args));
      await call("registerCaptureRelease", target, options, { ...f, run });
      assert.equal(
        f.db.prepare("SELECT id FROM progression_capture_deployments WHERE revoked_at IS NULL").get().id,
        NEXT,
      );
      assert.equal(
        f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs WHERE disabled_at IS NULL").get().n,
        0,
      );
      assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_epochs").get().n, 1);
    } finally {
      f.db.close();
    }
  });

  it("fails closed without overwriting a different still-active release", async () => {
    const f = fixture();
    try {
      await call("registerCaptureRelease", target, options, f);
      const run = async (args) => (args[0] === "deployments" ? { ...deployment, id: NEXT } : f.run(args));
      await assert.rejects(() => call("registerCaptureRelease", target, options, { ...f, run }));
      assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_deployments").get().n, 1);
      assert.equal(
        f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_deployments WHERE revoked_at IS NULL").get().n,
        0,
      );
    } finally {
      f.db.close();
    }
  });

  it("keeps failed or unknown deployment and health evidence closed", async () => {
    for (const fail of ["metadata", "health", "changed", "insert_unknown", "readback_unknown", "cleanup_unknown"]) {
      const f = fixture();
      let statuses = 0;
      const run = async (args) => {
        if (args[0] === "deployments" && ++statuses === 2 && fail === "changed") return { ...deployment, id: NEXT };
        if (args[0] === "versions" && fail === "metadata") throw new Error("secret payload must not escape");
        if (args[0] === "d1" && args[6].startsWith("UPDATE") && fail === "cleanup_unknown")
          throw new Error("unknown revoke");
        if (args[0] === "d1" && args[6].startsWith("INSERT") && ["insert_unknown", "cleanup_unknown"].includes(fail)) {
          await f.run(args);
          throw new Error("write committed but network timed out");
        }
        if (args[0] === "d1" && args[6].startsWith("SELECT id") && fail === "readback_unknown") return [];
        return f.run(args);
      };
      try {
        await assert.rejects(() =>
          call("registerCaptureRelease", target, options, {
            run,
            fetchHealth: fail === "health" ? async () => ({ ...health, db: "unreachable" }) : f.fetchHealth,
          }),
        );
        assert.equal(
          f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_deployments WHERE revoked_at IS NULL").get().n,
          fail === "cleanup_unknown" ? 1 : 0,
          fail,
        );
      } finally {
        f.db.close();
      }
    }
  });

  it("requires an acknowledged revoke and an independently complete empty readback", async () => {
    for (const run of [
      async () => {
        throw new Error("timeout");
      },
      async () => [],
      async () => [{ success: false, results: [] }],
      async () => [{ success: true, results: [] }],
      async () => [{ success: true, results: [{ active: 1 }] }],
    ]) {
      await assert.rejects(() => call("revokeCaptureRelease", target, run));
    }
  });

  it("rejects malformed target and health origin before registration and refuses invalid D1 receipts", async () => {
    const f = fixture();
    try {
      await assert.rejects(() => call("revokeCaptureRelease", { ...target, databaseId: "invalid" }, f.run));
      assert.equal(f.calls.length, 0);
      await assert.rejects(() =>
        call("registerCaptureRelease", target, { ...options, base: "https://evil.example" }, f),
      );
      assert.equal(
        f.calls.some((args) => args[0] !== "d1"),
        false,
      );
      for (const payload of [
        null,
        {},
        [],
        [{ success: true }],
        [
          { success: true, results: [] },
          { success: true, results: [] },
        ],
      ]) {
        await assert.rejects(() => call("revokeCaptureRelease", target, async () => payload));
      }
    } finally {
      f.db.close();
    }
  });

  it("checks fresh health with direct or configured proxy transport and closes on an unusable response", async () => {
    const originalFetch = globalThis.fetch;
    const originalProxy = process.env.PROXY_URL;
    try {
      for (const state of ["default", "direct", "proxy", "bad_status", "bad_json"]) {
        const f = fixture();
        const requests = [];
        if (state === "default") delete process.env.PROXY_URL;
        else process.env.PROXY_URL = state === "proxy" ? "http://127.0.0.1:7897" : "";
        globalThis.fetch = async (url, init) => {
          requests.push({ url, init });
          return {
            status: state === "bad_status" ? 503 : 200,
            json: async () => {
              if (state === "bad_json") throw new Error("malformed private health body");
              return health;
            },
          };
        };
        try {
          if (state.startsWith("bad")) {
            await assert.rejects(() => call("registerCaptureRelease", target, options, { run: f.run }));
            assert.equal(
              f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_deployments WHERE revoked_at IS NULL").get()
                .n,
              0,
            );
          } else await call("registerCaptureRelease", target, options, { run: f.run });
          assert.equal(requests.length, 1);
          assert.equal(requests[0].url, "https://p.isuyee.com/api/health");
          assert.equal(requests[0].init.redirect, "error");
          assert.equal(Boolean(requests[0].init.dispatcher), state === "proxy");
          assert.ok(requests[0].init.signal instanceof AbortSignal);
        } finally {
          f.db.close();
        }
      }
    } finally {
      globalThis.fetch = originalFetch;
      if (originalProxy === undefined) delete process.env.PROXY_URL;
      else process.env.PROXY_URL = originalProxy;
    }
  });

  it("uses hex text literals so shell metacharacters and SQL syntax remain inert release provenance", async () => {
    const malicious = "release'; DROP TABLE campaigns; -- `whoami` $(secret)\nA&B|C";
    const f = fixture();
    const run = async (args) =>
      args[0] === "versions"
        ? { ...version, annotations: { "workers/tag": TAG, "workers/message": malicious } }
        : f.run(args);
    try {
      await call("registerCaptureRelease", target, { ...options, message: malicious }, { ...f, run });
      assert.equal(
        f.db.prepare("SELECT release_message FROM progression_capture_deployments").get().release_message,
        malicious,
      );
      assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM campaigns").get().n, 0);
      assert.equal(
        f.calls.filter((args) => args[0] === "d1").some((args) => args[6].includes(malicious)),
        false,
      );
    } finally {
      f.db.close();
    }
  });

  it("rejects malformed, split, stale and failed proof before constructing registration SQL", () => {
    assert.match(call("captureReleaseSql", proof), /^INSERT/);
    for (const changed of [
      { ...proof, expectedTag: "gh-short" },
      { ...proof, expectedMessage: "" },
      { ...proof, expectedMessage: "x".repeat(2049) },
      {
        ...proof,
        deployment: {
          ...deployment,
          versions: [
            { version_id: VERSION, percentage: 50 },
            { version_id: NEXT, percentage: 50 },
          ],
        },
      },
      { ...proof, version: { ...version, id: NEXT } },
      { ...proof, health: { ...health, cloudflareVersion: { id: NEXT, tag: TAG } } },
      { ...proof, health: { ...health, db: "missing-schema-version" } },
    ]) {
      assert.throws(() => call("captureReleaseSql", changed));
    }
  });

  it("executes the installed Wrangler JavaScript with no shell and does not disclose raw failures", async () => {
    const calls = [];
    const run = call("createCaptureWrangler", "/workspace", (...args) => {
      calls.push(args);
      return { status: 0, stdout: "[]" };
    });
    assert.deepEqual(await run(["d1", "execute", DATABASE, "--remote", "--json", "--command", "SELECT 1"]), []);
    assert.equal(calls[0][0], process.execPath);
    assert.equal(calls[0][2].shell, false);
    assert.equal(calls[0][2].timeout, 45_000);
    assert.equal(calls[0][1].includes("SELECT 1"), true);
    const failing = call("createCaptureWrangler", "/workspace", () => ({
      status: 1,
      stdout: "token=SECRET",
      stderr: "SECRET",
    }));
    await assert.rejects(
      () => failing([]),
      (error) => !error.message.includes("SECRET"),
    );
    const incomplete = call("createCaptureWrangler", "/workspace", () => ({ status: 0, stdout: "incomplete{" }));
    await assert.rejects(() => incomplete([]));
    const thrown = call("createCaptureWrangler", "/workspace", () => {
      throw new Error("token=SECRET");
    });
    await assert.rejects(
      () => thrown([]),
      (error) => !error.message.includes("SECRET"),
    );
  });

  const diagnosticCases = [
    ["metadata", "version-read", "unknown", "closed"],
    ["health", "proof-validation", "proof-mismatch", "closed"],
    ["changed", "deployment-recheck", "race", "closed"],
    ["insert_unknown", "registration-write", "d1-unconfirmed", "closed"],
    ["readback_unknown", "registration-readback", "d1-unconfirmed", "closed"],
    ["cleanup_unknown", "registration-write", "d1-unconfirmed", "unconfirmed"],
  ];
  const RELEASE_ID = "44444444-4444-4444-8444-444444444444";
  for (const [fail, substep, category, cleanup] of diagnosticCases) {
    it(`persists a sanitized ${substep}/${category} diagnostic (cleanup ${cleanup}) for ${fail}`, async () => {
      const s = failureFixture({ fail });
      try {
        await assert.rejects(() => call("registerCaptureRelease", target, { ...options, releaseId: RELEASE_ID }, s.io));
        assert.equal(s.diagnostics.length, 1);
        const diagnostic = s.diagnostics[0];
        assert.equal(diagnostic.schemaVersion, 1);
        assert.equal(diagnostic.kind, "capture-register-diagnostic");
        assert.equal(diagnostic.releaseId, RELEASE_ID);
        assert.equal(diagnostic.substep, substep);
        assert.equal(diagnostic.category, category);
        assert.equal(diagnostic.cleanup.outcome, cleanup);
        assert.equal(typeof diagnostic.at, "string");
        assert.ok(!JSON.stringify(diagnostic).includes("secret payload must not escape"));
      } finally {
        s.f.db.close();
      }
    });
  }

  it("failed deployment recheck never executes the registration INSERT", async () => {
    const s = failureFixture({ fail: "changed" });
    try {
      await assert.rejects(() => call("registerCaptureRelease", target, options, s.io));
      assert.equal(s.diagnostics[0].category, "race");
      assert.equal(s.f.calls.filter((args) => args[0] === "d1" && args[6].startsWith("INSERT")).length, 0);
    } finally {
      s.f.db.close();
    }
  });

  it("keeps timeout, nonzero exit and invalid JSON distinguishable without raw output", async () => {
    for (const [fail, category, exitCode] of [
      ["timeout", "timeout", 124],
      ["nonzero", "nonzero-command", 1],
      ["invalid-json", "invalid-json", null],
    ]) {
      const s = failureFixture({ fail });
      try {
        await assert.rejects(() => call("registerCaptureRelease", target, options, s.io));
        const diagnostic = s.diagnostics[0];
        assert.equal(diagnostic.category, category, fail);
        assert.ok(!JSON.stringify(diagnostic).includes("raw output"), fail);
        if (exitCode === null) assert.equal(Object.hasOwn(diagnostic, "exitCode"), false);
        else assert.equal(diagnostic.exitCode, exitCode);
        assert.equal(
          s.f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_deployments WHERE revoked_at IS NULL").get().n,
          0,
          fail,
        );
      } finally {
        s.f.db.close();
      }
    }
  });

  it("cleanup failure preserves the original classification and reports unconfirmed closure", async () => {
    const s = failureFixture({ fail: "cleanup_unknown" });
    try {
      await assert.rejects(() => call("registerCaptureRelease", target, options, s.io), /closure is unconfirmed/);
      assert.equal(s.diagnostics[0].category, "d1-unconfirmed");
      assert.equal(s.diagnostics[0].cleanup.outcome, "unconfirmed");
    } finally {
      s.f.db.close();
    }
  });

  it("never lets sentinel secrets reach persisted diagnostics or the thrown error", async () => {
    const f = fixture();
    const diagnostics = [];
    const writeDiagnostic = (diagnostic) => diagnostics.push(diagnostic);
    const run = async (args) => {
      if (args[0] === "versions")
        throw Object.assign(new Error("token=SECRET"), {
          code: "SECRET",
          cause: { code: "UND_ERR_CONNECT_TIMEOUT", statusMessage: "SECRET", cause: { sql: "SELECT SECRET" } },
          exitCode: "SECRET",
        });
      return f.run(args);
    };
    try {
      await assert.rejects(
        () => call("registerCaptureRelease", target, options, { run, fetchHealth: f.fetchHealth, writeDiagnostic }),
        (error) => !JSON.stringify(error.message).includes("SECRET"),
      );
      const text = JSON.stringify(diagnostics[0]);
      assert.ok(!text.includes("SECRET"));
      assert.ok(!text.includes("token="));
      assert.ok(!text.includes("SELECT"));
      assert.equal(Object.hasOwn(diagnostics[0], "exitCode"), false);
    } finally {
      f.db.close();
    }
  });

  it("diagnostic-write failure never blocks capture closure and recovery", async () => {
    for (const fail of ["insert_unknown", "readback_unknown"]) {
      const s = failureFixture({ fail });
      s.io.writeDiagnostic = async () => {
        throw new Error("archive unavailable");
      };
      try {
        await assert.rejects(() => call("registerCaptureRelease", target, options, s.io));
        assert.equal(
          s.f.db.prepare("SELECT COUNT(*) AS n FROM progression_capture_deployments WHERE revoked_at IS NULL").get().n,
          0,
          fail,
        );
      } finally {
        s.f.db.close();
      }
    }
  });

  it("maps unrecognized failure shapes to the unknown category", async () => {
    const f = fixture();
    const diagnostics = [];
    const run = async (args) => {
      if (args[0] === "versions") throw new Error("some unrelated internal marker");
      return f.run(args);
    };
    try {
      await assert.rejects(() =>
        call("registerCaptureRelease", target, options, {
          run,
          fetchHealth: f.fetchHealth,
          writeDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
        }),
      );
      assert.equal(diagnostics[0].category, "unknown");
      assert.equal(diagnostics[0].substep, "version-read");
    } finally {
      f.db.close();
    }
  });
});
