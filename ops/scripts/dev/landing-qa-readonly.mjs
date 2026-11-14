import assert from "node:assert/strict";
import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { activeDeployment } from "../ci/release-record.mjs";

const WORKER = "keitaro-landing-qa";
const HOST = "landing-qa.isuyee.com";
const MIGRATION = "landing-qa-v1";

/** Wrangler may create .wrangler/tmp beside its config, including during read-only commands. */
export function withQaWranglerConfig(archive, action) {
  assert.equal(typeof action, "function");
  const artifact = join(archive, "artifact"),
    files = ["worker.js", "wrangler.json"];
  assert.ok(lstatSync(artifact).isDirectory() && !lstatSync(artifact).isSymbolicLink());
  assert.deepEqual(readdirSync(artifact).sort(), files);
  const original = files.map((name) => {
    const file = join(artifact, name),
      stat = lstatSync(file);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 16 * 1024 * 1024);
    const bytes = readFileSync(file);
    assert.equal(bytes.length, stat.size);
    return { name, bytes };
  });
  const parent = resolve(tmpdir()),
    temporary = mkdtempSync(join(parent, "landing-qa-wrangler-"));
  try {
    for (const { name, bytes } of original) {
      const target = join(temporary, name);
      writeFileSync(target, bytes, { flag: "wx", mode: 0o600 });
      assert.deepEqual(readFileSync(target), bytes, "QA command copy differs from the archived artifact");
    }
    const result = action(join(temporary, "wrangler.json"));
    assert.ok(!result || typeof result.then !== "function", "QA Wrangler callback must be synchronous");
    return result;
  } finally {
    // Delete only the exclusive temporary directory allocated by this invocation.
    const owned = resolve(temporary);
    assert.ok(dirname(owned) === parent && basename(owned).startsWith("landing-qa-wrangler-"));
    rmSync(owned, { recursive: true, force: true });
  }
}

export function stableQaResources(snapshot) {
  const timer = snapshot.zone?.development_mode;
  assert.ok(typeof timer === "boolean" || Number.isSafeInteger(timer), "QA development mode metadata is invalid");
  return { ...snapshot, zone: { ...snapshot.zone, development_mode: typeof timer === "boolean" ? timer : timer > 0 } };
}

export function assertQaResourceScope(snapshot, accountId) {
  const { zone, domains, dns, serviceExists } = snapshot;
  assert.equal(zone?.name, "isuyee.com");
  assert.equal(zone.status, "active");
  assert.equal(zone.account?.id, accountId);
  assert.match(zone.id, /^[a-f0-9]{32}$/);
  assert.ok(Array.isArray(domains) && Array.isArray(dns));
  if (!serviceExists) {
    assert.equal(domains.length, 0, "QA hostname belongs to an existing service");
    assert.equal(dns.length, 0, "QA hostname already has DNS");
    return;
  }
  assert.equal(domains.length, 1, "Exactly one owned QA Custom Domain is required");
  const domain = domains[0];
  assert.equal(domain.hostname, HOST);
  assert.equal(domain.service, WORKER);
  assert.equal(domain.environment, "production");
  assert.equal(domain.zone_id, zone.id);
  assert.ok(
    dns.length <= 1 && dns.every((record) => record.name === HOST && record.proxied === true),
    "QA DNS scope changed",
  );
}

/** Shared GET-only inventory plus the original five protected checks; no deployment capabilities. */
export function createQaProtectedReader({ account, cf, wranglerJson, fetcher, identity, readSecrets }) {
  const list = async (path) => {
    const data = await cf(path);
    assert.ok(Array.isArray(data.result));
    const info = data.result_info;
    assert.ok(info && typeof info === "object" && !Array.isArray(info), "Cloudflare list metadata missing");
    for (const key of ["page", "per_page", "count", "total_count"])
      assert.ok(Number.isSafeInteger(info[key]) && info[key] >= 0, "Cloudflare list metadata invalid");
    assert.equal(info.page, 1, "Cloudflare list did not start at page one");
    assert.equal(info.count, data.result.length, "Cloudflare page count mismatch");
    assert.equal(info.total_count, data.result.length, "Cloudflare inventory is incomplete");
    assert.ok(info.per_page >= info.count, "Cloudflare page size mismatch");
    // Custom Domains omits total_pages; equal page and total counts still prove completeness.
    if (Object.hasOwn(info, "total_pages"))
      assert.ok(
        Number.isSafeInteger(info.total_pages) &&
          (info.total_pages === 1 || (info.total_pages === 0 && info.total_count === 0)),
        "Cloudflare inventory spans multiple pages or has invalid metadata",
      );
    return data.result;
  };
  const resources = async (serviceExists) => {
    const zones = await list(`zones?name=isuyee.com&account.id=${account}&per_page=50`);
    assert.equal(zones.length, 1);
    const domains = await list(`accounts/${account}/workers/domains?page=1&per_page=100`);
    const relevant = domains.filter((item) => item.hostname === HOST || item.service === WORKER);
    const dns = await list(`zones/${zones[0].id}/dns_records?name=${HOST}&per_page=100`);
    const result = { zone: zones[0], domains: relevant, dns, serviceExists };
    assertQaResourceScope(result, account);
    return result;
  };
  const inspect = async () => {
    const service = await cf(`accounts/${account}/workers/services/${WORKER}`, true);
    if (!service) return { exists: false };
    const migrationTag = service.result?.default_environment?.script?.migration_tag;
    assert.equal(migrationTag, MIGRATION, "QA DO migration boundary changed");
    const deployment = activeDeployment(wranglerJson(["deployments", "status", "--name", WORKER, "--json"]));
    const version = wranglerJson(["versions", "view", deployment.versions[0].version_id, "--name", WORKER, "--json"]);
    assert.equal(version.id, deployment.versions[0].version_id);
    const bindings = version.resources?.bindings;
    assert.ok(Array.isArray(bindings) && bindings.length === 4, "QA bindings differ from the fixed resource contract");
    assert.deepEqual(bindings.map((b) => [b.name, b.type]).sort(), [
      ["CF_VERSION_METADATA", "version_metadata"],
      ["QA_ADMIN_TOKEN", "secret_text"],
      ["QA_JOURNAL", "durable_object_namespace"],
      ["QA_RECEIVER_TOKEN", "secret_text"],
    ]);
    const journal = bindings.find((b) => b.name === "QA_JOURNAL");
    assert.equal(journal.class_name, "LandingQaJournal");
    assert.match(journal.namespace_id, /^[a-f0-9]{32}$/);
    assert.ok(!journal.script_name || journal.script_name === WORKER);
    return {
      exists: true,
      migrationTag,
      namespaceId: journal.namespace_id,
      deploymentId: deployment.id,
      versionId: version.id,
      versionTag: version.annotations?.["workers/tag"] ?? null,
      versionMessage: version.annotations?.["workers/message"] ?? null,
    };
  };
  const edge = async (path, authorization, form) => {
    const response = await fetcher(`https://${HOST}${path}`, {
      method: form ? "POST" : "GET",
      body: form?.toString(),
      headers: {
        "user-agent": "KeitaroLandingQA/1.0",
        accept: "application/json",
        ...(authorization ? { authorization } : {}),
        ...(form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
      },
      redirect: "manual",
      signal: AbortSignal.timeout(20000),
    });
    assert.equal(response.headers.get("cf-mitigated"), null, "QA request was challenged");
    assert.match(response.headers.get("content-type") ?? "", /^application\/json(?:;|$)/i);
    assert.match(response.headers.get("cache-control") ?? "", /(?:^|,)\s*no-store(?:\s*,|$)/);
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    assert.equal(response.headers.get("location"), null);
    return { status: response.status, body: await response.json() };
  };
  const healthy = async (current) => {
    const value = await edge("/health");
    assert.equal(value.status, 200);
    assert.equal(value.body.ok, true);
    assert.equal(value.body.service, WORKER);
    assert.equal(value.body.protocol, 1);
    assert.equal(value.body.version, current.versionId);
    assert.equal(value.body.tag, current.versionTag);
    assert.equal(value.body.execution, "versioned");
    return value.body;
  };
  const verifyProtected = async (state) => {
    const secrets = readSecrets();
    await healthy(state);
    const run = "qarelease-" + identity.releaseId.replaceAll("-", "");
    const path = "/admin/runs/" + run;
    const denied = await edge(path);
    assert.equal(denied.status, 401);
    assert.equal(denied.body.error, "unauthorized");
    const missing = await edge(path, `Bearer ${secrets.QA_ADMIN_TOKEN}`);
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error, "run_not_found");
    const receiverPath = `/receive/${run}/auth`;
    const rejected = await edge(receiverPath);
    assert.equal(rejected.status, 401);
    assert.equal(rejected.body.error, "unauthorized");
    const form = new URLSearchParams({
      key: secrets.QA_RECEIVER_TOKEN,
      click_id: identity.releaseId,
      conversion_id: "release-auth",
      campaign_id: "1",
      offer_id: "1",
      status: "sale",
    });
    const receiver = await edge(receiverPath, undefined, form);
    assert.equal(receiver.status, 404);
    assert.equal(receiver.body.error, "run_not_found");
  };
  return { resources, inspect, verifyProtected };
}
