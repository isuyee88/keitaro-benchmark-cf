#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import ts from "typescript";
import { Agent } from "undici";
import {
  APPROVED_FLOOR as floor,
  approvedRemote,
  readRecoveryOriginal,
  validateRecoveryBusiness,
  verifyArtifactBytes,
} from "./local-reader-floor-recovery.mjs";
import { safeBusinessPath } from "./local-reader-floor-business-evidence.mjs";
import { canonical, digest, readSafeBytes, UUID } from "./local-upload-confirmation-evidence.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SHA = /^[a-f0-9]{40}$/;
const attributes = ["campaignId", "flowId", "offerId", "landingId", "sourceId"];
const same = (a, b, reason) => assert.equal(canonical(a), canonical(b), reason);
const bindingLists = [
  ["d1_databases", "database_id"],
  ["kv_namespaces", "id"],
  ["analytics_engine_datasets", "dataset"],
];

function parseConfig(text) {
  const { config, error } = ts.parseConfigFileTextToJson("wrangler.jsonc", text);
  assert.ok(!error && config && typeof config === "object", "reader_stage_configuration");
  return config;
}

function bindingIdentity(config, remoteRequired = false) {
  assert.equal(config?.name, floor.workerName, "reader_stage_worker");
  const identities = {};
  for (const [key, field] of bindingLists) {
    const entries = config[key];
    assert.ok(Array.isArray(entries) && entries.length > 0, "reader_stage_binding_list");
    assert.equal(
      new Set(entries.map((entry) => entry?.binding)).size,
      entries.length,
      "reader_stage_binding_duplicate",
    );
    assert.ok(
      entries.every(
        (entry) =>
          typeof entry?.binding === "string" &&
          typeof entry[field] === "string" &&
          entry[field] &&
          (!remoteRequired || entry.remote === true),
      ),
      "reader_stage_binding_identity",
    );
    identities[key] = Object.fromEntries(entries.map((entry) => [entry.binding, entry[field]]));
  }
  assert.ok(typeof config.analytics?.binding === "string", "reader_stage_analytics");
  if (remoteRequired) {
    assert.equal(config.vars?.ENVIRONMENT, "prod", "reader_stage_remote_environment");
    assert.equal(config.analytics.remote, true, "reader_stage_remote_analytics");
  }
  return { ...identities, analytics: config.analytics.binding };
}

function expectedRows(report, readObservation) {
  const obs = report.observations;
  const landing = obs.landing;
  const cases = [
    {
      ids: obs.cacheCohort.clickIds,
      campaignId: obs.fixture.campaignId,
      clickQuery: obs.clickQuery.file,
      conversionQuery: obs.conversionQuery.file,
      conversionId: obs.postback.conversionId,
      clickId: obs.click.clickId,
    },
    {
      ids: [landing.clickId],
      campaignId: landing.campaignId,
      clickQuery: landing.clickQueryFile,
      conversionQuery: landing.conversionQueryFile,
      conversionId: readObservation(landing.postbackFile).request.body.conversionId,
      clickId: landing.clickId,
    },
  ];
  const raw = cases.map(({ ids, campaignId, clickQuery, conversionQuery, conversionId, clickId }) => {
    assert.match(campaignId, /^[1-9][0-9]*$/, "reader_stage_campaign_id");
    assert.match(conversionId, /^[A-Za-z0-9_-]{1,128}$/, "reader_stage_conversion_id");
    const clicks = readObservation(clickQuery).response.body.rows;
    const conversions = readObservation(conversionQuery).response.body.rows;
    const originalClicks = ids.map((id) => {
      assert.match(id, UUID, "reader_stage_click_id");
      return uniqueRow(clicks, "clickId", id);
    });
    const conversion = uniqueRow(conversions, "conversionId", conversionId);
    assert.equal(conversion.clickId, clickId, "reader_stage_original_conversion");
    return { campaignId, originalClicks, conversion };
  });
  const observedAt = Math.min(
    ...report.files.map(({ path }) => Date.parse(readObservation(path).observedAt)).filter(Number.isFinite),
  );
  assert.ok(Number.isFinite(observedAt), "reader_stage_observation_time");
  return { cases: raw, since: new Date(observedAt - 60_000).toISOString() };
}

function uniqueRow(rows, key, value) {
  assert.ok(Array.isArray(rows), "reader_stage_rows");
  const matches = rows.filter((row) => row?.[key] === value);
  assert.equal(matches.length, 1, "reader_stage_unique_row");
  return matches[0];
}

function sameAttribution(actual, original) {
  for (const key of attributes)
    assert.ok(String(actual[key] ?? "") === String(original[key] ?? ""), "reader_stage_attribution");
}

async function checkedJson(fetchImpl, url, { method = "GET", headers, body } = {}) {
  let response;
  try {
    response = await fetchImpl(url, { method, headers, body, redirect: "error", signal: AbortSignal.timeout(20_000) });
  } catch {
    throw Error("reader_stage_loopback_transport");
  }
  if (response.status !== 200) throw Error(`reader_stage_loopback_http_${response.status}`);
  try {
    return await response.json();
  } catch {
    throw Error("reader_stage_loopback_json");
  }
}

/** Validate the installed evidence and use candidate Vite to read the same production-bound rows. */
export async function runReaderFloorStage(
  { root, base, head, tree, common, installedRoot, report, credentialsFile },
  io,
) {
  const origin = new URL(base);
  assert.ok(
    origin.protocol === "http:" && origin.hostname === "127.0.0.1" && origin.port && origin.origin === base,
    "reader_stage_loopback_origin",
  );
  assert.ok(SHA.test(head ?? "") && SHA.test(tree ?? ""), "reader_stage_source_identity");
  const candidate = { head, tree, clean: true };
  const installed = { head: floor.sha, tree: floor.tree, clean: true };
  const checkSources = () => {
    same(io.inspect(root), candidate, "reader_stage_candidate_checkout");
    same(io.inspect(installedRoot), installed, "reader_stage_installed_checkout");
  };
  checkSources();
  const getConfig = (sha) => parseConfig(io.gitRead(["show", `${sha}:wrangler.jsonc`], false));
  const candidateBindings = bindingIdentity(getConfig(head));
  same(candidateBindings, bindingIdentity(getConfig(floor.sha)), "reader_stage_installed_binding_identity");
  const { records } = readRecoveryOriginal(common);
  const release = records["release.json"];
  const artifact = records["do-lifecycle-artifact.json"];
  const smoke = records["verification.json"];
  const target = approvedRemote();
  assert.ok(
    release?.status === "success" &&
      release?.evidenceMode === "bypass" &&
      release.releaseId === floor.releaseId &&
      release.sha === floor.sha &&
      release.tree === floor.tree &&
      release.version_id === floor.versionId &&
      release.deployment_id === floor.deploymentId &&
      release.version_tag === target.versionTag &&
      release.version_message === target.versionMessage &&
      artifact?.candidateSha === floor.sha &&
      artifact.candidateTree === floor.tree &&
      smoke?.source?.artifactSha256 === artifact.artifactSha256 &&
      release.deliveryProtocol?.artifactSha256 === artifact.artifactSha256,
    "reader_stage_original_release",
  );
  const schema = smoke.evidence?.snapshot?.health?.db;
  assert.match(schema ?? "", /^\d+\.\d+\.\d+$/, "reader_stage_installed_schema");
  verifyArtifactBytes(artifact, join(installedRoot, "dist"));
  const reportBytes = readSafeBytes(report);
  const reportBody = JSON.parse(reportBytes.toString("utf8"));
  const directory = dirname(report);
  const rawBytes = new Map();
  const readObservationBytes = (path) => {
    assert.ok(safeBusinessPath(path), "reader_stage_observation_path");
    if (!rawBytes.has(path)) rawBytes.set(path, readSafeBytes(join(directory, path)));
    return rawBytes.get(path);
  };
  validateRecoveryBusiness(reportBody, {
    context: {
      installed: { sha: floor.sha, tree: floor.tree },
      tool: { sha: head },
      artifactSha256: artifact.artifactSha256,
      expectedRemote: target,
    },
    gitRead: io.gitRead,
    readObservationBytes,
  });
  const { cases, since } = expectedRows(reportBody, (path) => JSON.parse(readObservationBytes(path).toString("utf8")));
  const configPath = join(root, ".wrangler.dev-remote.jsonc");
  const server = await io.start({ root, host: origin.hostname, port: Number(origin.port) });
  try {
    assert.ok(
      server.address?.address === origin.hostname && server.address.port === Number(origin.port),
      "reader_stage_server_identity",
    );
    checkSources();
    const configBytes = readSafeBytes(configPath);
    same(
      bindingIdentity(parseConfig(configBytes.toString("utf8")), true),
      candidateBindings,
      "reader_stage_generated_bindings",
    );
    const health = await checkedJson(io.fetchImpl, new URL("/api/health", base));
    assert.ok(health?.status === "ok" && health.environment === "prod" && health.db === schema, "reader_stage_health");
    const credentials = parseEnv(readSafeBytes(credentialsFile).toString("utf8"));
    assert.ok(credentials.ADMIN_USERNAME && credentials.ADMIN_PASSWORD, "reader_stage_credentials");
    const login = await checkedJson(io.fetchImpl, new URL("/api/admin/auth/login", base), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: credentials.ADMIN_USERNAME, password: credentials.ADMIN_PASSWORD }),
    });
    assert.ok(
      login?.ok === true && typeof login.token === "string" && /^[A-Za-z0-9._-]+$/.test(login.token),
      "reader_stage_login",
    );
    const headers = { authorization: `Bearer ${login.token}` };
    const query = async (path, params) => {
      const url = new URL(path, base);
      url.search = new URLSearchParams(params);
      const result = await checkedJson(io.fetchImpl, url, { headers });
      assert.ok(result?.ok === true && Array.isArray(result.rows), "reader_stage_query");
      return result.rows;
    };
    for (const { campaignId, originalClicks, conversion } of cases) {
      const rows = await query("/api/admin/clicks", { campaign_id: campaignId, since_iso: since, limit: "200" });
      for (const expected of originalClicks) {
        const row = uniqueRow(rows, "clickId", expected.clickId);
        assert.ok(row.context?.workerVersion === floor.versionId, "reader_stage_worker_version");
        sameAttribution(row, expected);
      }
      const conversions = await query("/api/admin/conversions", {
        campaign_id: campaignId,
        since_iso: since,
        conversion_id: conversion.conversionId,
        limit: "2",
      });
      const row = uniqueRow(conversions, "conversionId", conversion.conversionId);
      assert.ok(row.clickId === conversion.clickId, "reader_stage_conversion_click");
      sameAttribution(row, conversion);
    }
    checkSources();
    assert.ok(digest(readSafeBytes(configPath)) === digest(configBytes), "reader_stage_config_changed");
    assert.ok(digest(readSafeBytes(report)) === digest(reportBytes), "reader_stage_report_changed");
    for (const [path, bytes] of rawBytes)
      assert.ok(digest(readSafeBytes(join(directory, path))) === digest(bytes), "reader_stage_observation_changed");
    verifyArtifactBytes(artifact, join(installedRoot, "dist"));
    return {
      base,
      environment: "remote",
      sourceTree: tree,
      remoteBindings: true,
      mocked: false,
      checks: [
        {
          name: "installed-artifact-and-business-evidence",
          status: 0,
          artifactSha256: artifact.artifactSha256,
          businessSha256: digest(reportBytes),
        },
        { name: "candidate-loopback-production-bindings", status: 0, configurationSha256: digest(configBytes), schema },
        {
          name: "installed-click-and-conversion-readback",
          status: 0,
          flights: cases.length,
          workerVersion: floor.versionId,
        },
      ],
    };
  } finally {
    await server.close();
  }
}

function git(cwd, args, trim = true) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const value = execFileSync("git", args, {
    cwd,
    env,
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return trim ? value.trim() : value;
}

async function startRemote({ root, host, port }) {
  const { createServer } = await import("vite");
  let vite;
  try {
    vite = await createServer({
      root,
      configFile: join(root, "vite.config.ts"),
      mode: "remote",
      logLevel: "silent",
      server: { host, port, strictPort: true, ws: false, watch: null },
      plugins: [
        {
          name: "reader-floor-stage-startup-cleanup",
          enforce: "pre",
          configureServer: {
            order: "pre",
            handler(server) {
              // Keep a handle if a later plugin fails before createServer returns.
              vite = server;
            },
          },
        },
      ],
    });
    assert.equal(resolve(vite.config.root), resolve(root), "reader_stage_vite_root");
    assert.equal(vite.config.mode, "remote", "reader_stage_vite_mode");
    await vite.listen();
    return { address: vite.httpServer?.address(), close: () => vite.close() };
  } catch (error) {
    await vite?.close();
    throw error;
  }
}

async function main() {
  const env = process.env;
  assert.ok(
    env.LOCAL_STAGE_BASE_URL &&
      env.LOCAL_STAGE_HEAD &&
      env.LOCAL_STAGE_TREE &&
      env.LOCAL_STAGE_EVIDENCE_FILE &&
      env.READER_FLOOR_ARTIFACT_ROOT &&
      env.READER_FLOOR_BUSINESS_FILE &&
      env.READER_FLOOR_CREDENTIAL_FILE,
    "reader_stage_required_environment",
  );
  const agent = new Agent();
  try {
    const evidence = await runReaderFloorStage(
      {
        root: ROOT,
        base: env.LOCAL_STAGE_BASE_URL,
        head: env.LOCAL_STAGE_HEAD,
        tree: env.LOCAL_STAGE_TREE,
        common: resolve(ROOT, git(ROOT, ["rev-parse", "--git-common-dir"])),
        installedRoot: resolve(env.READER_FLOOR_ARTIFACT_ROOT),
        report: resolve(env.READER_FLOOR_BUSINESS_FILE),
        credentialsFile: resolve(env.READER_FLOOR_CREDENTIAL_FILE),
      },
      {
        inspect: (path) => ({
          head: git(path, ["rev-parse", "HEAD"]),
          tree: git(path, ["rev-parse", "HEAD^{tree}"]),
          clean: !git(path, ["status", "--porcelain", "--untracked-files=normal"]),
        }),
        gitRead: (args, trim) => git(ROOT, args, trim),
        start: startRemote,
        fetchImpl: (url, options) => fetch(url, { ...options, dispatcher: agent }),
      },
    );
    writeFileSync(env.LOCAL_STAGE_EVIDENCE_FILE, JSON.stringify(evidence, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } finally {
    await agent.close();
  }
}

export async function runReaderFloorStageCli(run = main) {
  try {
    // Vite closes its server, but the remote binding transport retains process handles.
    // Exit only after verification, evidence writing and both cleanup paths have settled.
    await run();
    process.exit(0);
  } catch (error) {
    const label = /^(reader_stage_[a-z0-9_]+|recovery_[a-z0-9_]+)\b/.exec(error?.message ?? "")?.[1];
    console.error(`[reader-floor-stage] FAIL: ${label ?? "verification unavailable"}`);
    process.exit(1);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await runReaderFloorStageCli();
