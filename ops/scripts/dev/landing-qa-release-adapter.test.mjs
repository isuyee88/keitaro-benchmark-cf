import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import ts from "typescript";
import { createQaReleaseIo, executeQaRelease, readQaAcceptedState } from "./landing-qa-release.mjs";
import { qaArtifactSha256, readQaReleaseEvidence } from "./landing-qa-evidence.mjs";
import { writeQaArchiveProof } from "./landing-qa-archive.mjs";
import { LOCAL_CHECKS } from "./preflight-evidence.mjs";

const repo = "isuyee88/keitaro-benchmark-cf";
const account = "1".repeat(32),
  zone = "2".repeat(32),
  namespace = "3".repeat(32);
const head = "e".repeat(40),
  tree = "b".repeat(40);
const identity = {
  sha: "a".repeat(40),
  tree,
  prNumber: 334,
  releaseId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
};
identity.message = `commit=${identity.sha} source=local-qa pr=https://github.com/${repo}/pull/334 release=${identity.releaseId}`;
const oldReleaseId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const previous = {
  exists: true,
  migrationTag: "landing-qa-v1",
  namespaceId: namespace,
  versionId: "dddddddd-0000-4000-8000-dddddddddddd",
  deploymentId: "dddddddd-1111-4111-8111-dddddddddddd",
  versionTag: `gh-${"d".repeat(40)}`,
  versionMessage: `commit=${"d".repeat(40)} source=local-qa pr=https://github.com/${repo}/pull/330 release=${oldReleaseId}`,
};
const current = {
  exists: true,
  migrationTag: "landing-qa-v1",
  namespaceId: namespace,
  versionId: "aaaaaaaa-0000-4000-8000-aaaaaaaaaaaa",
  deploymentId: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
  versionTag: `gh-${identity.sha}`,
  versionMessage: identity.message,
};
const checks = [
  "actual-version-health",
  "admin-auth-rejected",
  "sqlite-authenticated-read",
  "receiver-auth-rejected",
  "receiver-authenticated-missing-run",
];
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const headers = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "content-type": "application/json",
};

async function fixture(t, options = {}) {
  const root = mkdtempSync(join(tmpdir(), "landing-qa-release-adapter-"));
  assert.ok(root.startsWith(resolve(tmpdir()) + "/") || root.startsWith(resolve(tmpdir()) + "\\"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const isolatedEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  assert.equal(spawnSync("git", ["init", "--quiet", root], { env: isolatedEnv, windowsHide: true }).status, 0);
  const common = join(root, ".git");
  const put = (path, bytes) => {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return file;
  };
  const putJson = (path, value) => put(path, JSON.stringify(value));
  const config = ts.parseConfigFileTextToJson(
    "qa",
    readFileSync(new URL("../../../qa/landing-receiver/wrangler.jsonc", import.meta.url), "utf8"),
  ).config;
  const built = { ...config, main: "worker.js" };
  delete built.$schema;
  put(".gstack/landing-qa-artifact/worker.js", "export class LandingQaJournal {}\nexport default {fetch(){}};\n");
  putJson(".gstack/landing-qa-artifact/wrangler.json", built);
  const verifier = put("qa/landing-receiver/verify-local.mjs", "// adapter fixture, not real acceptance\n");
  putJson("node_modules/wrangler/package.json", { name: "wrangler", version: "4.157.0" });
  const secrets = { QA_ADMIN_TOKEN: "admin_" + "x".repeat(32), QA_RECEIVER_TOKEN: "receiver_" + "y".repeat(32) };
  const secretFile = putJson(".gstack/credentials.private.json", secrets);
  const business = {
    kind: "landing-qa-local",
    trackerChainTested: false,
    environment: "local-workerd",
    sourceTree: tree,
    remoteBindings: false,
    mocked: false,
    cloudflareJsdTested: false,
    artifactSha256: hash(readFileSync(join(root, ".gstack/landing-qa-artifact/worker.js"))),
    artifactConfigSha256: hash(readFileSync(join(root, ".gstack/landing-qa-artifact/wrangler.json"))),
    checks: [
      { name: "workerd-sqlite", status: 0 },
      { name: "browser-navigation", status: 0 },
    ],
  };
  const stage = {
    version: 1,
    kind: "landing-qa-local",
    head,
    tree,
    toolchain: { node: process.version, wrangler: "4.157.0" },
    build: { status: 0, artifactSha256: qaArtifactSha256(root) },
    check: { path: "qa/landing-receiver/verify-local.mjs", sha256: hash(readFileSync(verifier)) },
    business: { ...business, evidenceSha256: hash(JSON.stringify(business)) },
  };
  const receipt = { version: 1, head, tree, checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })) };
  putJson(`.git/local-release-evidence/${head}/preflight.json`, receipt);
  putJson(`.git/local-qa-release-evidence/${head}/stage.json`, stage);
  putJson(`.git/local-qa-release-evidence/${head}/business.json`, business);
  const pull = {
    number: 334,
    state: "closed",
    merged: true,
    merged_at: "2026-11-14T00:00:00Z",
    base: { ref: "main", repo: { full_name: repo } },
    head: { sha: head, repo: { full_name: repo } },
    merge_commit_sha: identity.sha,
  };
  const prefix = `repos/${repo}/`;
  const responses = {
    [prefix + "git/ref/heads/main"]: { object: { sha: identity.sha } },
    [prefix + `commits/${identity.sha}/pulls?per_page=100`]: [[pull]],
    [prefix + "pulls/334"]: pull,
    [prefix + `commits/${head}/status?per_page=100`]: [
      { sha: head, statuses: [{ context: "local/preflight", state: "success" }] },
    ],
    [prefix + `git/commits/${head}`]: { sha: head, tree: { sha: tree } },
    [prefix + `git/commits/${identity.sha}`]: { sha: identity.sha, tree: { sha: tree } },
  };
  const api = (path) => {
    assert.ok(Object.hasOwn(responses, path), path);
    return structuredClone(responses[path]);
  };
  const proof = readQaReleaseEvidence(repo, identity.sha, { root, api });
  const calls = [],
    requests = [];
  let remote = options.existing ? { ...previous } : { exists: false };
  let uploaded = false,
    rolledBack = false;
  let zoneReads = 0,
    domainReads = 0,
    dnsReads = 0;
  const invoke = (command, args, settings) => {
    calls.push({ command, args, settings });
    if (command === "git") {
      const argument = args.join(" ");
      const answers = {
        "rev-parse --git-common-dir": common,
        "status --porcelain --untracked-files=normal": "",
        "rev-parse HEAD": identity.sha,
        "rev-parse HEAD^{tree}": tree,
      };
      if (args[0] === "check-ignore") return { status: 0, stdout: "" };
      assert.ok(Object.hasOwn(answers, argument), argument);
      return { status: 0, stdout: answers[argument] };
    }
    assert.equal(command, process.execPath);
    assert.equal(settings.shell, false);
    if (options.wranglerCache) {
      const config = args[args.indexOf("--config") + 1],
        artifact = join(common, "local-qa-releases", identity.releaseId, "artifact");
      for (const file of ["worker.js", "wrangler.json"])
        assert.deepEqual(readFileSync(join(dirname(config), file)), readFileSync(join(artifact, file)));
      mkdirSync(join(dirname(config), ".wrangler", "tmp"), { recursive: true });
      writeFileSync(join(dirname(config), ".wrangler", "tmp", "owned-cache"), "offline CLI cache");
      assert.equal(existsSync(join(artifact, ".wrangler")), false);
    }
    const cmd = args[1];
    if (cmd === "deploy") {
      uploaded = true;
      remote = {
        ...current,
        ...(options.foreign ? { versionTag: "gh-foreign", versionMessage: "foreign-release" } : {}),
        ...(options.namespaceDrift ? { namespaceId: "9".repeat(32) } : {}),
      };
      if (options.uploadError) return { status: 1, stdout: secrets.QA_ADMIN_TOKEN, stderr: "private upload failure" };
      return { status: 0, stdout: "one upload" };
    }
    if (cmd === "rollback") {
      rolledBack = true;
      remote = { ...previous, deploymentId: "dddddddd-2222-4222-8222-dddddddddddd" };
      return { status: 0, stdout: "restored" };
    }
    if (cmd === "deployments")
      return {
        status: 0,
        stdout: JSON.stringify({
          id: remote.deploymentId,
          versions: [{ version_id: remote.versionId, percentage: 100 }],
        }),
      };
    if (cmd === "versions")
      return {
        status: 0,
        stdout: JSON.stringify({
          id: remote.versionId,
          annotations: { "workers/tag": remote.versionTag, "workers/message": remote.versionMessage },
          resources: {
            bindings: [
              { name: "CF_VERSION_METADATA", type: "version_metadata" },
              { name: "QA_ADMIN_TOKEN", type: "secret_text" },
              {
                name: "QA_JOURNAL",
                type: "durable_object_namespace",
                class_name: "LandingQaJournal",
                namespace_id: remote.namespaceId,
              },
              { name: "QA_RECEIVER_TOKEN", type: "secret_text" },
            ],
          },
        }),
      };
    throw new Error("unexpected command " + cmd);
  };
  const fetchImpl = async (url, request = {}) => {
    const u = new URL(url);
    requests.push({ url, request });
    const response = (body, status = 200, responseHeaders = headers) =>
      new Response(JSON.stringify(body), { status, headers: responseHeaders });
    if (u.hostname === "api.cloudflare.com") {
      assert.equal(request.method ?? "GET", "GET");
      assert.equal(request.redirect, "error");
      if (u.pathname.endsWith("/workers/services/keitaro-landing-qa"))
        return remote.exists
          ? response({
              success: true,
              result: { default_environment: { script: { migration_tag: remote.migrationTag } } },
            })
          : response({ success: false, errors: [{ code: 10090 }] }, 404);
      if (u.pathname.endsWith("/zones")) {
        const value = {
          id: zone,
          name: "isuyee.com",
          status: "active",
          account: { id: account },
          development_mode: 0,
          paused: false,
          type: "full",
        };
        return response({
          success: true,
          result: [options.zoneRecord ? options.zoneRecord(value, ++zoneReads) : value],
          result_info: { page: 1, per_page: 50, count: 1, total_pages: 1, total_count: 1 },
        });
      }
      if (u.pathname.endsWith("/workers/domains")) {
        const result = [
          ...Array.from({ length: options.otherDomains ?? 0 }, (_, index) => ({
            hostname: `other-${index}.isuyee.com`,
            service: `other-${index}`,
            environment: "production",
            zone_id: zone,
          })),
          ...(remote.exists
            ? [
                {
                  hostname: "landing-qa.isuyee.com",
                  service: "keitaro-landing-qa",
                  environment: "production",
                  zone_id: zone,
                },
              ]
            : []),
        ];
        const values = options.domainRecords ? options.domainRecords(result, ++domainReads) : result;
        const info = { page: 1, per_page: 100, count: values.length, total_count: values.length, total_pages: 1 };
        return response({
          success: true,
          result: values,
          result_info: options.domainInfo ? options.domainInfo(info) : info,
        });
      }
      if (u.pathname.endsWith("/dns_records")) {
        const result = options.dnsRecords ? options.dnsRecords(++dnsReads) : [];
        return response({
          success: true,
          result,
          result_info: { page: 1, per_page: 100, count: result.length, total_count: result.length, total_pages: 1 },
        });
      }
      throw new Error("Unexpected CF read " + u.pathname);
    }
    assert.equal(u.hostname, "landing-qa.isuyee.com");
    assert.equal(request.redirect, "manual");
    if (u.pathname === "/health")
      return response({
        ok: true,
        service: "keitaro-landing-qa",
        protocol: 1,
        version: remote.versionId,
        tag: remote.versionTag,
        execution: "versioned",
      });
    const badCredentials =
      (options.badBaseline && !uploaded) ||
      (options.badCurrent && uploaded && !rolledBack) ||
      (options.badRollback && rolledBack);
    if (u.pathname.startsWith("/admin/runs/"))
      return request.headers?.authorization === `Bearer ${secrets.QA_ADMIN_TOKEN}` && !badCredentials
        ? response({ error: "run_not_found" }, 404)
        : response({ error: "unauthorized" }, 401);
    if (u.pathname.startsWith("/receive/")) {
      assert.equal(u.search, "", "release credentials never enter query");
      const form = new URLSearchParams(request.body);
      return request.method === "POST" && form.get("key") === secrets.QA_RECEIVER_TOKEN && !badCredentials
        ? response({ error: "run_not_found" }, 404)
        : response({ error: "unauthorized" }, 401);
    }
    throw new Error("Unexpected edge request " + u.pathname);
  };
  if (options.existing) {
    const base = `.git/local-qa-releases/${oldReleaseId}`;
    putJson(base + "/release.json", {
      kind: "landing-qa-release",
      status: "success",
      sha: "d".repeat(40),
      tree,
      prNumber: 330,
      releaseId: oldReleaseId,
      message: previous.versionMessage,
      ...previous,
    });
    putJson(base + "/verification.json", {
      status: "all-passed",
      versionId: previous.versionId,
      checks,
      trackerChainTested: false,
    });
    putJson(base + "/cloudflare.json", previous);
    if (!options.missingArchive) {
      for (const file of ["worker.js", "wrangler.json"])
        put(base + "/artifact/" + file, readFileSync(join(root, ".gstack/landing-qa-artifact", file)));
      writeQaArchiveProof(
        join(root, base),
        { ...proof, number: 330, mainSha: "d".repeat(40), pr: { ...proof.pr, mergeCommit: { oid: "d".repeat(40) } } },
        root,
      );
    }
  }
  const env = {
    CLOUDFLARE_ACCOUNT_ID: account,
    CLOUDFLARE_API_TOKEN: "offline-test-only",
    QA_RELEASE_SECRETS_FILE: secretFile,
    PROXY_URL: "",
  };
  const io = await createQaReleaseIo(identity, proof, { root, env, invoke, fetchImpl, api });
  return {
    root,
    common,
    put,
    putJson,
    env,
    secrets,
    secretFile,
    io,
    proof,
    invoke,
    fetchImpl,
    api,
    calls,
    requests,
    archive: join(common, "local-qa-releases", identity.releaseId),
    readRecord: () =>
      JSON.parse(readFileSync(join(common, "local-qa-releases", identity.releaseId, "release.json"), "utf8")),
    getRemote: () => ({ ...remote }),
    setRemote: (state) => {
      remote = state;
    },
  };
}

test("real release adapter uploads fixed archived artifact and two secrets exactly once", async (t) => {
  const f = await fixture(t, { wranglerCache: true });
  const record = await executeQaRelease(identity, f.io);
  assert.equal(record.status, "success");
  const deploys = f.calls.filter((call) => call.args[1] === "deploy");
  assert.equal(deploys.length, 1);
  const commandConfig = deploys[0].args.at(-1);
  assert.notEqual(commandConfig, join(f.archive, "artifact", "wrangler.json"));
  assert.equal(existsSync(dirname(commandConfig)), false, "Owned CLI copy and cache must be cleaned");
  assert.deepEqual(deploys[0].args.slice(1), [
    "deploy",
    "--no-bundle",
    "--upload-source-maps",
    "false",
    "--secrets-file",
    f.secretFile,
    "--tag",
    `gh-${identity.sha}`,
    "--message",
    identity.message,
    "--config",
    commandConfig,
  ]);
  assert.equal(existsSync(join(f.common, "local-release.lock")), false);
  assert.deepEqual(JSON.parse(readFileSync(join(f.archive, "verification.json"))).checks, checks);
  assert.equal(JSON.stringify(f.readRecord()).includes(f.secrets.QA_ADMIN_TOKEN), false);
});

for (const otherDomains of [0, 20])
  test(`real adapter accepts complete domain pagination without total_pages (${otherDomains} existing domains)`, async (t) => {
    const f = await fixture(t, {
      otherDomains,
      domainInfo: ({ total_pages: _pages, ...info }) => ({ ...info, per_page: info.count }),
    });
    const record = await executeQaRelease(identity, f.io);
    assert.equal(record.status, "success");
    assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 1);
    const inventories = f.requests.filter(({ url }) => new URL(url).pathname.endsWith("/workers/domains"));
    assert.ok(inventories.length >= 3, "inventory is checked before and after upload");
    for (const { url } of inventories) {
      assert.equal(new URL(url).searchParams.get("page"), "1");
      assert.equal(new URL(url).searchParams.get("per_page"), "100");
    }
  });

for (const [name, domainInfo] of [
  ["missing metadata", () => undefined],
  ["missing total", ({ total_count: _total, ...info }) => info],
  ["string total", (info) => ({ ...info, total_count: String(info.total_count) })],
  ["negative total", (info) => ({ ...info, total_count: -1 })],
  ["partial list", (info) => ({ ...info, total_count: info.count + 1 })],
  ["wrong current page", (info) => ({ ...info, page: 2 })],
  ["missing current page", ({ page: _page, ...info }) => info],
  ["wrong page count", (info) => ({ ...info, count: info.count + 1 })],
  ["missing page count", ({ count: _count, ...info }) => info],
  ["undersized page", (info) => ({ ...info, per_page: info.count - 1 })],
  ["negative pages", (info) => ({ ...info, total_pages: -1 })],
  ["string pages", (info) => ({ ...info, total_pages: "1" })],
  ["multiple pages", (info) => ({ ...info, total_pages: 2 })],
])
  test(`real adapter rejects ${name} before any upload`, async (t) => {
    const f = await fixture(t, { otherDomains: 20, domainInfo });
    await assert.rejects(executeQaRelease(identity, f.io), /QA_RELEASE_FAILED/);
    assert.equal(f.readRecord().failedStep, "snapshot");
    assert.equal(f.readRecord().uploadAttempted, false);
    assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 0);
    assert.equal(f.calls.filter((call) => call.args[1] === "rollback").length, 0);
    assert.equal(existsSync(join(f.common, "local-release.lock")), false);
  });

for (const [before, after] of [
  [-110643283, -110643441],
  [0, -1],
  [-1, 0],
  [3600, 3599],
])
  test(`resource stability permits development mode timer ${before} to ${after} without altering raw archive`, async (t) => {
    const f = await fixture(t, {
      zoneRecord: (value, read) => ({ ...value, development_mode: read === 1 ? before : after }),
    });
    assert.equal((await executeQaRelease(identity, f.io)).status, "success");
    assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 1);
    assert.equal(JSON.parse(readFileSync(join(f.archive, "before.json"))).resources.zone.development_mode, before);
  });

for (const [before, after] of [
  [0, 3600],
  [-1, 3600],
  [3600, 0],
  [3600, -1],
])
  test(`resource stability blocks development mode switch ${before} to ${after} before upload`, async (t) => {
    const f = await fixture(t, {
      zoneRecord: (value, read) => ({ ...value, development_mode: read === 1 ? before : after }),
    });
    await assert.rejects(executeQaRelease(identity, f.io), /QA_RELEASE_FAILED/);
    assert.equal(f.readRecord().failedStep, "assertStable");
    assert.equal(f.readRecord().uploadAttempted, false);
    assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 0);
  });

for (const [name, value] of [
  ["missing", undefined],
  ["null", null],
  ["string", "0"],
  ["boolean", false],
  ["fraction", 0.5],
  ["unsafe", Number.MAX_SAFE_INTEGER + 1],
])
  test(`resource stability rejects ${name} development mode metadata before upload`, async (t) => {
    const f = await fixture(t, { zoneRecord: (record) => ({ ...record, development_mode: value }) });
    await assert.rejects(executeQaRelease(identity, f.io), /QA_RELEASE_FAILED/);
    assert.equal(f.readRecord().uploadAttempted, false);
    assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 0);
  });

for (const [name, changed] of [
  ["zone identity", { id: "9".repeat(32) }],
  ["zone account", { account: { id: "9".repeat(32) } }],
  ["zone status", { status: "pending" }],
  ["zone paused", { paused: true }],
  ["zone type", { type: "partial" }],
  ["other zone metadata", { modified_on: "2026-11-14T00:00:00Z" }],
])
  test(`resource stability still rejects ${name} drift before upload`, async (t) => {
    const f = await fixture(t, { zoneRecord: (value, read) => ({ ...value, ...(read > 1 ? changed : {}) }) });
    await assert.rejects(executeQaRelease(identity, f.io), /QA_RELEASE_FAILED/);
    assert.equal(f.readRecord().failedStep, "assertStable");
    assert.equal(f.readRecord().uploadAttempted, false);
    assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 0);
  });

for (const [name, changed] of [
  ["domain service", { service: "another-worker" }],
  ["domain environment", { environment: "staging" }],
  ["domain zone", { zone_id: "9".repeat(32) }],
  ["domain hostname", { hostname: "another.isuyee.com" }],
])
  test(`resource stability still rejects ${name} drift before upload`, async (t) => {
    const f = await fixture(t, {
      existing: true,
      domainRecords: (values, read) => values.map((value) => ({ ...value, ...(read > 1 ? changed : {}) })),
    });
    await assert.rejects(executeQaRelease(identity, f.io), /QA_RELEASE_FAILED/);
    assert.equal(f.readRecord().failedStep, "assertStable");
    assert.equal(f.readRecord().uploadAttempted, false);
    assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 0);
  });

const scopedDns = { id: "4".repeat(32), name: "landing-qa.isuyee.com", type: "A", content: "192.0.2.1", proxied: true };
for (const [name, after] of [
  ["DNS type", [{ ...scopedDns, type: "CNAME" }]],
  ["DNS target", [{ ...scopedDns, content: "192.0.2.2" }]],
  ["DNS proxy", [{ ...scopedDns, proxied: false }]],
  ["DNS removal", []],
  ["DNS addition", [scopedDns, { ...scopedDns, id: "5".repeat(32) }]],
])
  test(`resource stability still rejects ${name} drift before upload`, async (t) => {
    const f = await fixture(t, { existing: true, dnsRecords: (read) => (read === 1 ? [scopedDns] : after) });
    await assert.rejects(executeQaRelease(identity, f.io), /QA_RELEASE_FAILED/);
    assert.equal(f.readRecord().failedStep, "assertStable");
    assert.equal(f.readRecord().uploadAttempted, false);
    assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 0);
  });

test("real adapter upload error after activation preserves first DO and never retries", async (t) => {
  const f = await fixture(t, { uploadError: true });
  await assert.rejects(executeQaRelease(identity, f.io), /QA_RELEASE_FAILED/);
  assert.equal(f.calls.filter((call) => call.args[1] === "deploy").length, 1);
  assert.equal(
    f.calls.some((call) => call.args[1] === "rollback"),
    false,
  );
  assert.equal(f.readRecord().recovery.action, "forward");
  assert.equal(f.readRecord().failedStep, "upload");
  assert.equal(JSON.stringify(f.readRecord()).includes(f.secrets.QA_ADMIN_TOKEN), false);
});

test("real adapter leaves competing foreign version untouched", async (t) => {
  const f = await fixture(t, { foreign: true });
  await assert.rejects(executeQaRelease(identity, f.io));
  assert.equal(f.readRecord().recovery.action, "manual");
  assert.equal(
    f.calls.some((call) => call.args[1] === "rollback"),
    false,
  );
});

test("same common-directory lock collision does not remove another release lock", async (t) => {
  const f = await fixture(t);
  f.putJson(".git/local-release.lock/owner.json", { releaseId: "another-owner" });
  await assert.rejects(executeQaRelease(identity, f.io));
  assert.equal(JSON.parse(readFileSync(join(f.common, "local-release.lock/owner.json"))).releaseId, "another-owner");
  assert.equal(
    f.calls.some((call) => call.args[1] === "deploy"),
    false,
  );
});

test("release identity collision preserves the earlier archive and releases only its own lock", async (t) => {
  const f = await fixture(t);
  const prior = { status: "success", preserved: true };
  f.putJson(`.git/local-qa-releases/${identity.releaseId}/release.json`, prior);
  await assert.rejects(executeQaRelease(identity, f.io));
  assert.deepEqual(f.readRecord(), prior);
  assert.equal(existsSync(join(f.common, "local-release.lock")), false);
  assert.equal(
    f.calls.some((call) => call.args[1] === "deploy"),
    false,
  );
});

for (const failure of ["outside", "extra-key", "same-secret", "artifact-changed"])
  test("real adapter rejects " + failure + " before upload", async (t) => {
    const f = await fixture(t);
    if (failure === "outside") f.env.QA_RELEASE_SECRETS_FILE = f.putJson("outside.json", f.secrets);
    if (failure === "extra-key")
      f.putJson(".gstack/credentials.private.json", { ...f.secrets, CLOUDFLARE_API_TOKEN: "forbidden" });
    if (failure === "same-secret")
      f.putJson(".gstack/credentials.private.json", { ...f.secrets, QA_RECEIVER_TOKEN: f.secrets.QA_ADMIN_TOKEN });
    if (failure === "artifact-changed")
      f.put(
        ".gstack/landing-qa-artifact/worker.js",
        "export class LandingQaJournal {}\nexport default {fetch(){return 'changed'}};\n",
      );
    await assert.rejects(executeQaRelease(identity, f.io));
    assert.equal(
      f.calls.some((call) => call.args[1] === "deploy"),
      false,
    );
  });

for (const [name, options, expected] of [
  ["baseline credentials", { existing: true, badBaseline: true }, "snapshot"],
  ["namespace drift", { existing: true, namespaceDrift: true }, "readRelease"],
  ["wrong current credentials", { existing: true, badCurrent: true }, "verify"],
  ["rollback credentials", { existing: true, uploadError: true, badRollback: true }, "upload"],
])
  test("real adapter handles " + name, async (t) => {
    const f = await fixture(t, options);
    await assert.rejects(executeQaRelease(identity, f.io));
    const record = f.readRecord();
    assert.equal(record.failedStep, expected);
    if (name === "baseline credentials") assert.equal(record.uploadAttempted, false);
    if (name === "namespace drift" || name === "rollback credentials") assert.equal(record.recovery.action, "manual");
    if (name === "wrong current credentials")
      assert.deepEqual(record.recovery, { action: "rollback", confirmed: true });
  });

test("existing baseline requires archived artifact evidence, not just success JSON", async (t) => {
  const f = await fixture(t, { existing: true, missingArchive: true });
  await f.io.acquireLock();
  try {
    await f.io.prerequisites();
    await assert.rejects(f.io.snapshot(), /archive|evidence|artifact/i);
  } finally {
    await f.io.releaseLock();
  }
});

test("restoration cannot authorize an unrecorded deployment or incomplete recovery evidence", async (t) => {
  const f = await fixture(t, { existing: true, uploadError: true });
  await assert.rejects(executeQaRelease(identity, f.io));
  const restored = f.getRemote();
  assert.equal(readQaAcceptedState(f.common, restored).accepted, true);
  assert.throws(() =>
    readQaAcceptedState(f.common, { ...restored, deploymentId: "ffffffff-ffff-4fff-8fff-ffffffffffff" }),
  );
  for (const [file, change] of [
    ["restoration.json", (value) => ({ ...value, confirmed: false })],
    [
      "restoration.json",
      (value) => ({ ...value, verification: { ...value.verification, checks: checks.slice(0, 4) } }),
    ],
    ["restoration.json", (value) => ({ ...value, evidenceSha256: "0".repeat(64) })],
    [
      "restoration.json",
      (value) => ({ ...value, previous: { ...value.previous, deploymentId: restored.deploymentId } }),
    ],
    ["release.json", (value) => ({ ...value, recovery: { action: "manual" } })],
    ["release.json", (value) => ({ ...value, sha: "f".repeat(40) })],
    ["reconciliation.json", (value) => ({ ...value, namespaceId: "9".repeat(32) })],
  ]) {
    const path = join(f.archive, file),
      original = readFileSync(path);
    writeFileSync(path, JSON.stringify(change(JSON.parse(original))));
    assert.throws(() => readQaAcceptedState(f.common, restored), file);
    writeFileSync(path, original);
  }
});

test("confirmed rollback is accepted on the next release with its new deployment identity", async (t) => {
  const f = await fixture(t, { existing: true, uploadError: true });
  await assert.rejects(executeQaRelease(identity, f.io));
  assert.deepEqual(f.readRecord().recovery, { action: "rollback", confirmed: true });
  const next = { ...identity, releaseId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" };
  next.message = `commit=${next.sha} source=local-qa pr=https://github.com/${repo}/pull/334 release=${next.releaseId}`;
  const io = await createQaReleaseIo(next, f.proof, f);
  await io.acquireLock();
  try {
    await io.prerequisites();
    const accepted = await io.snapshot();
    assert.equal(accepted.accepted, true);
    assert.equal(accepted.deploymentId, f.getRemote().deploymentId);
    assert.notEqual(accepted.deploymentId, previous.deploymentId);
  } finally {
    await io.releaseLock();
  }
});
