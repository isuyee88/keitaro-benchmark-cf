import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import {
  APPROVED_FLOOR as a,
  approvedRemote,
  fileEntry,
  readRecoveryOriginal,
  gitRecoverySource,
  gitInputManifest,
  installedInputPaths,
  RECOVERY_AUTHORITY_FILES,
} from "./local-reader-floor-recovery.mjs";
import { canonical, digest } from "./local-upload-confirmation-evidence.mjs";
import {
  deploymentSmokeVerification,
  renderVerificationOutput,
  parseVerificationOutput,
} from "./release-verification-profile.mjs";
import { LOCAL_CHECKS } from "./preflight-evidence.mjs";
import { RECOVERY_COLLECTORS } from "./local-reader-floor-business-evidence.mjs";
import { encodeUuidToOutboundSubId as encodeUuidToSubId } from "../../../src/lib/crockford-base32.ts";
import { LANDING_SCHEMA_FILES, LANDING_CAPTURE_SQL, landingEventsSql } from "./local-reader-floor-landing-evidence.mjs";

export const uuid = (n) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;
export function recoveryFixture(t) {
  const common = mkdtempSync(join(tmpdir(), "reader-recovery-test-"));
  t.after(() => rmSync(common, { recursive: true, force: true }));
  const artifactDirectory = join(common, "input-artifact"),
    businessDirectory = join(common, "input-business");
  const config = {
    name: a.workerName,
    compatibility_date: "2026-11-01",
    compatibility_flags: ["nodejs_compat"],
    vars: { LANDING_DELIVERY_PUBLISHER: "1" },
    migrations: [{ tag: a.migrationTag }],
    durable_objects: { bindings: [{ name: "CTX", class_name: "ClickContextShard" }] },
    d1_databases: [{ binding: "DB", database_id: uuid(8) }],
  };
  const configText = JSON.stringify(config),
    toolSha = "c".repeat(40),
    toolTree = "d".repeat(40),
    head = "e".repeat(40),
    oldSha = "b".repeat(40);
  const sourceTexts = {
    "package-lock.json": readFileSync(new URL("../../../package-lock.json", import.meta.url), "utf8"),
    ...Object.fromEntries(
      LANDING_SCHEMA_FILES.map((path) => [path, readFileSync(new URL("../../../" + path, import.meta.url), "utf8")]),
    ),
    "wrangler.jsonc": configText,
    "shared/landing-delivery-release.ts": "export const LANDING_DELIVERY_READER = 2;",
    "src/routes/health.ts":
      'import { landingDeliveryProtocol } from "../../shared/landing-delivery-release"; const health = { landingDeliveryProtocol: landingDeliveryProtocol(c.env) };',
  };
  const gitRead = (args) => {
    if (args[0] === "rev-parse") return args[1].startsWith(toolSha) || args[1].startsWith(head) ? toolTree : a.tree;
    if (args[0] === "ls-tree") return "migrations/0000_initial.sql";
    if (args[0] === "show") {
      const path = args[1].slice(args[1].indexOf(":") + 1);
      return sourceTexts[path] ?? `reviewed-source:${path}`;
    }
    throw Error("unexpected test git");
  };
  const remote = approvedRemote(),
    protocol = { reader: 2, publisher: 1 },
    source = gitRecoverySource(gitRead, a.sha).protocol;
  const beforeRemote = {
    ...remote,
    deploymentId: uuid(4),
    versionId: uuid(5),
    versionTag: `gh-${oldSha}`,
    versionMessage: "previous",
  };
  const resources = {
    script: { etag: "opaque-version-etag" },
    script_runtime: {
      migration_tag: a.migrationTag,
      compatibility_date: config.compatibility_date,
      compatibility_flags: config.compatibility_flags,
    },
    bindings: [
      { name: "DB", type: "d1", id: uuid(8) },
      { name: "CTX", type: "durable_object_namespace", namespace_id: "9".repeat(32), class_name: "ClickContextShard" },
      { name: "LANDING_DELIVERY_PUBLISHER", type: "plain_text", text: "1" },
      { name: "ENVIRONMENT", type: "plain_text", text: "prod" },
    ],
  };
  const version = {
    id: a.versionId,
    annotations: { "workers/tag": remote.versionTag, "workers/message": remote.versionMessage },
    resources,
  };
  const snapshot = {
    remote,
    deployment: { id: a.deploymentId, versions: [{ version_id: a.versionId, percentage: 100 }] },
    version,
    baselineVersion: { ...structuredClone(version), id: beforeRemote.versionId },
    health: {
      status: "ok",
      environment: "prod",
      db: "1.30.0",
      cloudflareVersion: { id: a.versionId, tag: remote.versionTag },
      landingDeliveryProtocol: protocol,
    },
    captureRows: [
      { id: beforeRemote.deploymentId, resource_role: "production", revoked_at: "2026-11-27T01:00:00Z" },
      {
        id: a.deploymentId,
        resource_role: "production",
        worker_version_id: a.versionId,
        worker_version_tag: remote.versionTag,
        release_message: remote.versionMessage,
        evidence: `deployment:${a.deploymentId}`,
        verified_at: "2026-11-27T02:00:00Z",
        revoked_at: null,
      },
    ],
    migrationRows: [{ name: "0000_initial.sql" }],
  };
  const fingerprint = digest(
    canonical({ migrations: config.migrations, bindings: config.durable_objects, previewBindings: undefined }),
  );
  const candidate = { schemaVersion: 1, candidateSha: a.sha, candidateTree: a.tree };
  const transition = { previous: protocol, candidate: protocol, rollbackAllowed: true };
  const previousFields = {
    previousVersionId: beforeRemote.versionId,
    previousDeploymentId: beforeRemote.deploymentId,
    previousVersionTag: beforeRemote.versionTag,
  };
  const plan = {
    ...candidate,
    ...previousFields,
    mode: "ordinary",
    rollbackAllowed: true,
    accountId: a.accountId,
    workerName: a.workerName,
    baseSha: oldSha,
    baseTree: a.tree,
    previousMigrationTag: a.migrationTag,
    candidateMigrationTag: a.migrationTag,
    lifecycleFingerprint: fingerprint,
    baseLifecycleFingerprint: fingerprint,
    deliveryProtocol: transition,
  };
  const protocolPlan = {
    ...candidate,
    ...previousFields,
    ...transition,
    source,
    previousSource: source,
    // Historical pre-#1196 bypass archive (release e517e6f1) retained verbatim for the frozen
    // approved floor; new bypass records write floorEvidenceSha256:null and never strict-lookalike data.
    floorEvidenceSha256: digest("user-approved-gate-bypass"),
  };
  const artifactBytes = Buffer.from(configText),
    artifact = {
      ...candidate,
      lifecycleFingerprint: fingerprint,
      deliveryProtocol: protocol,
      deployConfigPath: "worker/wrangler.json",
      files: [fileEntry("worker/wrangler.json", artifactBytes)],
    };
  artifact.artifactSha256 = digest(canonical(artifact.files));
  const oldHead = "f".repeat(40),
    originalProof = {
      number: a.prNumber,
      pr: { state: "MERGED", baseRefName: "main", mergeCommit: { oid: a.sha }, headRefOid: oldHead },
      trees: { head: a.tree, merge: a.tree },
    };
  // Historical pre-#1196 bypass archive shape: only its source provenance was archived. It stays
  // read-only test data; new bypass proof records stage:{skipped:true} with no stage/check/business shape.
  const historical = { ...originalProof, stage: { check: { sha256: "a".repeat(64) } }, evidenceMode: "bypass" };
  const identity = {
    version_id: a.versionId,
    deployment_id: a.deploymentId,
    version_tag: remote.versionTag,
    version_message: remote.versionMessage,
  };
  const smoke = deploymentSmokeVerification({
    expected: remote,
    protocol,
    configText,
    previousVersionId: beforeRemote.versionId,
    snapshot,
    source: {
      sha: a.sha,
      tree: a.tree,
      stageHead: oldHead,
      stageScriptSha256: historical.stage.check.sha256,
      artifactSha256: artifact.artifactSha256,
      configSha256: digest(configText),
    },
  });
  const output = renderVerificationOutput(smoke),
    verification = parseVerificationOutput(output);
  const receipt = (sha, tree) => ({
    version: 1,
    head: sha,
    tree,
    checks: LOCAL_CHECKS.map((name) => ({ name, status: 0 })),
  });
  const stage = {
    version: 1,
    mode: "local-remote",
    head,
    tree: toolTree,
    build: { status: 0, artifactSha256: "a".repeat(64) },
    bundle: { status: 0 },
    check: {
      path: "ops/scripts/dev/reader-floor-stage.mjs",
      sha256: digest(gitRead(["show", toolSha + ":ops/scripts/dev/reader-floor-stage.mjs"])),
    },
    business: {
      base: "http://127.0.0.1:8809",
      environment: "remote",
      sourceTree: toolTree,
      remoteBindings: true,
      mocked: false,
      checks: [
        {
          name: "installed-artifact-and-business-evidence",
          status: 0,
          artifactSha256: artifact.artifactSha256,
          businessSha256: "f".repeat(64),
        },
        {
          name: "candidate-loopback-production-bindings",
          status: 0,
          configurationSha256: "a".repeat(64),
          schema: snapshot.health.db,
        },
        { name: "installed-click-and-conversion-readback", status: 0, flights: 2, workerVersion: a.versionId },
      ],
      evidenceSha256: "f".repeat(64),
    },
  };
  const toolArchive = { business: JSON.stringify(stage.business) };
  stage.business.evidenceSha256 = digest(toolArchive.business);
  const toolProof = {
    number: 600,
    mainSha: toolSha,
    pr: { state: "MERGED", baseRefName: "main", mergeCommit: { oid: toolSha }, headRefOid: head },
    trees: { head: toolTree, merge: toolTree },
    local: { sha: head, statuses: [{ context: "local/preflight", state: "success" }] },
    receipt: receipt(head, toolTree),
    stage,
  };
  const records = {
    "release.json": {
      mode: "local",
      status: "success",
      evidenceMode: "bypass",
      sha: a.sha,
      tree: a.tree,
      prNumber: a.prNumber,
      releaseId: a.releaseId,
      ...identity,
      deliveryProtocol: {
        protocol,
        planSha256: digest(canonical(protocolPlan)),
        artifactSha256: artifact.artifactSha256,
      },
    },
    "cloudflare-release.json": identity,
    "delivery-protocol-plan.json": protocolPlan,
    "do-lifecycle-after.json": remote,
    "do-lifecycle-before.json": { ...candidate, remote: beforeRemote },
    "do-lifecycle-plan.json": plan,
    "do-lifecycle-artifact.json": artifact,
    "local-source-evidence.json": historical,
    "previous-deployment.json": {
      id: beforeRemote.deploymentId,
      versions: [{ version_id: beforeRemote.versionId, percentage: 100 }],
    },
    "upload-result.json": { completed: true, outputSha256: "f".repeat(64) },
    "verification.json": verification,
  };
  const write = (path, bytes) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, bytes);
  };
  for (const [name, r] of Object.entries(records))
    write(join(common, "local-releases", a.releaseId, name), JSON.stringify(r));
  write(join(common, "local-releases", a.releaseId, "verification-output.txt"), output);
  write(join(artifactDirectory, artifact.deployConfigPath), artifactBytes);
  const original = readRecoveryOriginal(common);
  const context = {
    installed: { sha: a.sha, tree: a.tree, prNumber: a.prNumber, releaseId: a.releaseId },
    expectedRemote: remote,
    source,
    originalFiles: original.files,
    originalProof,
    originalPreflight: receipt(oldHead, a.tree),
    tool: { sha: toolSha, tree: toolTree, prNumber: 600 },
    toolProof,
    toolArchive,
    authorityFiles: gitInputManifest(gitRead, toolSha, RECOVERY_AUTHORITY_FILES),
    sourceInputs: gitInputManifest(gitRead, a.sha, installedInputPaths(gitRead)),
    artifactSha256: artifact.artifactSha256,
    businessSha256: "f".repeat(64),
  };
  write(join(common, "local-release-evidence", oldHead, "preflight.json"), JSON.stringify(context.originalPreflight));
  for (const [name, value] of Object.entries({ "preflight.json": toolProof.receipt, "stage.json": stage }))
    write(join(common, "local-release-evidence", head, name), JSON.stringify(value));
  write(join(common, "local-release-evidence", head, "business.json"), toolArchive.business);
  return {
    common,
    gitRead,
    context,
    original,
    artifactDirectory,
    businessDirectory,
    before: snapshot,
    after: structuredClone(snapshot),
    write,
    sourceTexts,
  };
}

export function bindFixtureStageReport(f) {
  const stage = f.context.toolProof.stage;
  stage.business.checks[0].businessSha256 = f.context.businessSha256;
  f.context.toolArchive.business = JSON.stringify(stage.business);
  stage.business.evidenceSha256 = digest(f.context.toolArchive.business);
  const directory = join(f.common, "local-release-evidence", stage.head);
  f.write(join(directory, "stage.json"), JSON.stringify(stage));
  f.write(join(directory, "business.json"), f.context.toolArchive.business);
}

export function businessFixture(context, gitRead) {
  const observedAt = "2026-11-27T04:00:00Z",
    first = uuid(11),
    second = uuid(12);
  const row = (id) => ({
    clickId: id,
    campaignId: "43",
    flowId: "60",
    offerId: "125",
    landingId: null,
    sourceId: "1",
    context: { workerVersion: context.expectedRemote.versionId, d1From: id === first ? "cfg-src:d1,cap-src:d1" : "" },
    requestContext: { asn: "15169", ip_reason: ["dc:asn"] },
  });
  const raw = (path, status, body, headers = {}, method = "GET") => ({
    observedAt,
    request: { method, origin: "https://p.isuyee.com", path },
    response: { status, headers, body },
  });
  const observations = {
    "click-0.json": raw("/c/recovery", 302, "", {
      location: `https://example.com/?subid=${encodeUuidToSubId(first)}`,
      "server-timing": "cfg-src:d1,cap-src:d1",
    }),
    "click-1.json": raw("/c/recovery", 302, "", {
      location: `https://example.com/?subid=${encodeUuidToSubId(second)}`,
      "server-timing": "cfg-src:cache,cap-src:cache",
    }),
    "click-query.json": raw("/api/admin/clicks", 200, { rows: [row(first), row(second)] }),
    "postback.json": raw("/api/postback", 200, { meta: { clickId: first, conversionId: "conversion-1" } }, {}, "POST"),
    "conversion-query.json": raw("/api/admin/conversions", 200, {
      rows: [{ ...row(first), conversionId: "conversion-1" }],
    }),
  };
  observations["postback.json"].request.body = { clickId: encodeUuidToSubId(first), conversionId: "conversion-1" };
  const report = {
    schemaVersion: 1,
    kind: "installed-reader-floor-business",
    environment: "production",
    remoteBindings: true,
    mocked: false,
    observedAt,
    incomplete: [],
    source: { sha: context.installed.sha, tree: context.installed.tree, artifactSha256: context.artifactSha256 },
    target: Object.fromEntries(
      ["accountId", "workerName", "deploymentId", "versionId"].map((k) => [k, context.expectedRemote[k]]),
    ),
    collector: {
      path: "ops/scripts/dev/reader-floor-business.mjs",
      sha256: digest(gitRead(["show", `${context.tool.sha}:ops/scripts/dev/reader-floor-business.mjs`])),
    },
    collectorFiles: RECOVERY_COLLECTORS.map((path) => ({
      path,
      sha256: digest(gitRead(["show", `${context.tool.sha}:${path}`], false)),
    })),
    checks: [
      "asn-hit",
      "cache-cohort",
      "click-persisted",
      "postback-attributed",
      "query-persisted",
      "landing-reader-capture",
    ].map((name) => ({ name, caseId: "shared-case", evidence: Object.keys(observations) })),
    observations: {
      fixture: { campaignId: "43", flowId: "60", offerId: "125" },
      click: { file: "click-0.json", clickId: first, subid: encodeUuidToSubId(first) },
      clickQuery: { file: "click-query.json" },
      postback: { file: "postback.json", conversionId: "conversion-1" },
      conversionQuery: { file: "conversion-query.json" },
      asn: { file: "click-query.json", clickId: first, expectedAsn: 15169, expectedReason: "dc:asn" },
      cacheCohort: { coldFile: "click-0.json", warmFile: "click-1.json", clickIds: [first, second] },
      landing: { mode: "historical-authority" },
    },
  };
  const landing = landingFixture(context, raw);
  Object.assign(observations, landing.observations);
  report.observations.landing = landing.scope;
  report.checks.find((c) => c.name === "landing-reader-capture").evidence = Object.keys(landing.observations);
  const seal = () => {
    report.files = Object.entries(observations).map(([path, v]) => fileEntry(path, Buffer.from(JSON.stringify(v))));
    return Buffer.from(JSON.stringify(report));
  };
  seal();
  return {
    report,
    observations,
    seal,
    readObservationBytes: (path) => Buffer.from(JSON.stringify(observations[path])),
  };
}

function landingFixture(context, raw) {
  const clickId = uuid(13),
    subid = encodeUuidToSubId(clickId),
    since = "2026-11-27T02:59:00.000Z",
    until = "2026-11-27T03:01:00.000Z";
  const scope = {
    mode: "current-independent-v1",
    campaignId: "43",
    flowId: "60",
    landingId: "10",
    offerId: "125",
    clickId,
    subid,
    generation: "business:test",
    ...Object.fromEntries(
      [
        "entry",
        "cta",
        "scope",
        "capture",
        "report",
        "events",
        "clickQuery",
        "postback",
        "conversionQuery",
        "browser",
      ].map((n) => [n + "File", "landing-" + n + ".json"]),
    ),
  };
  const row = {
    clickId,
    campaignId: "43",
    flowId: "60",
    landingId: "10",
    offerId: "125",
    sourceId: "1",
    context: { workerVersion: context.expectedRemote.versionId },
  };
  const metric = (value) => ({ value, state: "available", reason: null });
  const cta = "https://p.isuyee.com/cta/cta1.emitted.signature",
    location = `https://example.com/reader-floor?subid=${subid}&cost=0`;
  const summary = {
    version: "progression-report.v1",
    schema: "progression.v1",
    basis: "server-response-prepared-v1",
    population: "instrumented-v2",
    scope: { campaignId: "43", flowId: "60" },
    requestedRange: { since, until },
    timeAxis: "analytics-engine-timestamp",
    metrics: { lpViews: metric(1), lpClicks: metric(1), lpCtr: metric(100), offerVisits: metric(1) },
    capture: {
      state: "available",
      generation: scope.generation,
      evidence: "deployment:" + context.expectedRemote.deploymentId,
    },
    coverage: { complete: true, coveredIntervals: [{ since, until }], missingIntervals: [] },
    queryState: "ready",
    source: "ae",
    sampling: { mode: "adaptive", weighting: "automatic", exact: false },
    checkedAt: "2026-11-27T03:02:00.000Z",
    dataAsOf: until,
    stale: false,
  };
  const observations = {
    [scope.entryFile]: { ...raw("/c/43", 200, `<a href="${cta}">Offer</a>`), observedAt: "2026-11-27T03:00:00.000Z" },
    [scope.ctaFile]: {
      ...raw("/cta/cta1.emitted.signature", 302, "", { location }),
      observedAt: "2026-11-27T03:00:01.000Z",
    },
    [scope.scopeFile]: raw("/api/admin/flows/60", 200, {
      row: {
        id: 60,
        campaign_id: "43",
        state: "active",
        landing_offer_mode: "independent",
        collect_clicks: 1,
        schema_revision: uuid(14),
        landing_pool: [{ landing_id: "10" }],
        offer_pool: [{ offer_id: "125" }],
      },
    }),
    [scope.browserFile]: {
      browser: "chromium",
      freshContext: true,
      entryUrl: "https://p.isuyee.com/c/43",
      emittedCtaUrl: cta,
      clickedCtaUrl: cta,
      finalLocation: location,
      externalOfferFollowed: false,
    },
    [scope.clickQueryFile]: raw("/api/admin/clicks", 200, { rows: [row] }),
    [scope.conversionQueryFile]: raw("/api/admin/conversions", 200, {
      rows: [{ ...row, conversionId: "landing-conversion" }],
    }),
    [scope.postbackFile]: raw(
      "/api/postback",
      200,
      { meta: { clickId, conversionId: "landing-conversion" } },
      {},
      "POST",
    ),
    [scope.reportFile]: raw(
      "/api/report/progression?" +
        new URLSearchParams({ campaign_id: "43", flow_id: "60", since_iso: since, until_iso: until }),
      200,
      { ok: true, summary },
    ),
  };
  observations[scope.postbackFile].request.body = { clickId: subid, conversionId: "landing-conversion" };
  const remote = context.expectedRemote;
  observations[scope.captureFile] = {
    observedAt: "2026-11-27T03:03:00.000Z",
    request: {
      method: "POST",
      origin: "https://api.cloudflare.com",
      path: `/client/v4/accounts/${remote.accountId}/d1/database/3f392432-adad-40b5-8203-d2ee2c8e7c0b/query`,
      body: { sql: LANDING_CAPTURE_SQL, params: ["43", "60"] },
    },
    response: {
      status: 200,
      body: {
        success: true,
        result: [
          {
            success: true,
            results: [
              {
                generation: scope.generation,
                resource_role: "production",
                campaign_id: "43",
                flow_id: "60",
                deployment_id: remote.deploymentId,
                enabled_at: "2026-11-27T02:00:00.000Z",
                disabled_at: null,
                worker_version_id: remote.versionId,
                worker_version_tag: remote.versionTag,
                release_message: remote.versionMessage,
                evidence: "deployment:" + remote.deploymentId,
                verified_at: "2026-11-27T01:55:00.000Z",
                revoked_at: null,
              },
            ],
          },
        ],
      },
    },
  };
  const event = {
    schema: "progression.v1",
    eventId: uuid(15),
    clickId,
    flowId: "60",
    landingId: "10",
    sourceId: "1",
    occurredAt: "2026-11-27T03:00:00.000Z",
    flowSchemaRevision: uuid(14),
    selectionStage: "before",
    captureGeneration: scope.generation,
    country: "US",
    device: "desktop",
    os: "Linux",
    browser: "Chromium",
    campaignId: "43",
    count: 1,
    timestamp: "2026-11-27 03:00:02",
  };
  observations[scope.eventsFile] = {
    observedAt: "2026-11-27T03:03:00.000Z",
    request: {
      method: "POST",
      origin: "https://api.cloudflare.com",
      path: `/client/v4/accounts/${remote.accountId}/analytics_engine/sql`,
      body: landingEventsSql(scope),
    },
    response: {
      status: 200,
      body: {
        data: [
          { ...event, kind: "landing_view", actualOfferId: "", responseKind: "html", fromLanding: 0 },
          {
            ...event,
            eventId: uuid(16),
            kind: "offer_visit",
            actualOfferId: "125",
            responseKind: "http302",
            fromLanding: 1,
          },
        ],
      },
    },
  };
  return { scope, observations };
}
