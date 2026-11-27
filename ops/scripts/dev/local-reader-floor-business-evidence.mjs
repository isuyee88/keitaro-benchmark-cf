// Fixed assertions over sanitized raw observations from the separately executed, reviewed collector.
// A list of passing check names is never evidence of the installed business behavior.
import assert from "node:assert/strict";
import { decodeOutboundSubIdToUuid } from "../../../src/lib/crockford-base32.ts";
import { canonical, digest, HASH, UUID } from "./local-upload-confirmation-evidence.mjs";
import { validateAsnContract } from "./local-reader-floor-asn-evidence.mjs";
import { validateLandingBusiness } from "./local-reader-floor-landing-evidence.mjs";

export const RECOVERY_BUSINESS_CHECKS = Object.freeze([
  "asn-hit",
  "cache-cohort",
  "click-persisted",
  "postback-attributed",
  "query-persisted",
  "landing-reader-capture",
]);
const same = (a, b, label) => assert.equal(canonical(a), canonical(b), label);
const collector = "ops/scripts/dev/reader-floor-business.mjs";
export const RECOVERY_COLLECTORS = Object.freeze([
  collector,
  "ops/scripts/dev/reader-floor-asn-contract.mjs",
  "ops/scripts/dev/reader-floor-landing.mjs",
]);
const identifier = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(s);
export const safeBusinessPath = (s) =>
  typeof s === "string" && /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.json$/.test(s) && s !== "report.json";
const safePath = safeBusinessPath;
const normalized = (v) => (v === null || v === undefined ? "" : String(v));
function assertSanitized(value) {
  if (Array.isArray(value)) {
    value.forEach(assertSanitized);
    return;
  }
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (/^(token|key|password|secret|authorization|cookie|set-cookie)$/i.test(key))
      assert.ok(
        item === "[redacted]" || (key === "key" && typeof item === "string" && /^ipdb:idx:/.test(item)),
        "recovery_business_secret",
      );
    else assertSanitized(item);
  }
}

export function validateRecoveryBusiness(report, { context, gitRead, readObservationBytes } = {}) {
  assert.ok(
    report?.schemaVersion === 1 &&
      report.kind === "installed-reader-floor-business" &&
      report.environment === "production" &&
      report.remoteBindings === true &&
      report.mocked === false,
    "recovery_business_environment",
  );
  same(
    report.source,
    { sha: context.installed.sha, tree: context.installed.tree, artifactSha256: context.artifactSha256 },
    "recovery_business_source",
  );
  const remote = context.expectedRemote;
  same(
    report.target,
    Object.fromEntries(["accountId", "workerName", "deploymentId", "versionId"].map((k) => [k, remote[k]])),
    "recovery_business_target",
  );
  same(
    report.collector,
    { path: collector, sha256: digest(gitRead(["show", `${context.tool.sha}:${collector}`], false)) },
    "recovery_business_collector",
  );
  same(
    report.collectorFiles,
    RECOVERY_COLLECTORS.map((path) => ({
      path,
      sha256: digest(gitRead(["show", `${context.tool.sha}:${path}`], false)),
    })),
    "recovery_business_collector_closure",
  );
  assert.equal(
    digest(gitRead(["show", `${context.installed.sha}:src/lib/crockford-base32.ts`], false)),
    digest(gitRead(["show", `${context.tool.sha}:src/lib/crockford-base32.ts`], false)),
    "recovery_subid_decoder_source",
  );
  const observedAt = Date.parse(report.observedAt);
  assert.ok(Number.isFinite(observedAt), "recovery_business_timestamp");
  assert.ok(Array.isArray(report.incomplete) && report.incomplete.length === 0, "recovery_business_incomplete");
  assert.ok(
    Array.isArray(report.files) &&
      report.files.length >= 5 &&
      report.files.every(
        (f) =>
          safePath(f.path) &&
          HASH.test(f.sha256) &&
          Number.isSafeInteger(f.bytes) &&
          f.bytes > 0 &&
          f.bytes < 8 * 1024 * 1024,
      ) &&
      new Set(report.files.map((f) => f.path)).size === report.files.length,
    "recovery_business_raw_manifest",
  );
  assert.ok(
    Array.isArray(report.checks) && report.checks.length === RECOVERY_BUSINESS_CHECKS.length,
    "recovery_business_cases",
  );
  same(report.checks.map((c) => c.name).sort(), [...RECOVERY_BUSINESS_CHECKS].sort(), "recovery_business_scope");
  for (const c of report.checks)
    assert.ok(
      identifier(c.caseId) &&
        Array.isArray(c.evidence) &&
        c.evidence.length > 0 &&
        c.evidence.every((p) => report.files.some((f) => f.path === p)),
      "recovery_business_case_evidence",
    );
  const values = new Map(
    report.files.map((f) => {
      const bytes = readObservationBytes(f.path);
      assert.ok(bytes.length === f.bytes && digest(bytes) === f.sha256, "recovery_business_raw_bytes");
      const value = JSON.parse(bytes);
      assertSanitized(value);
      return [f.path, value];
    }),
  );
  const used = new Set();
  const readObservation = (path) => {
    assert.ok(values.has(path), "recovery_business_raw_reference");
    used.add(path);
    return values.get(path);
  };
  const raw = (path, route, status, method = "GET") => {
    assert.ok(safePath(path) && report.files.some((f) => f.path === path), "recovery_business_raw_reference");
    const v = readObservation(path);
    used.add(path);
    assert.ok(
      v &&
        Number.isFinite(Date.parse(v.observedAt)) &&
        Date.parse(v.observedAt) <= observedAt &&
        Date.parse(v.observedAt) >= Date.parse("2026-11-27T01:50:06.261Z"),
      "recovery_business_observation_time",
    );
    assert.ok(
      v.request?.origin === "https://p.isuyee.com" &&
        v.request.method === method &&
        typeof v.request.path === "string" &&
        route.test(v.request.path) &&
        !/[#\r\n]/.test(v.request.path) &&
        !/(?:[?&])(?:key|token|password|secret|authorization)=/i.test(v.request.path),
      "recovery_business_request",
    );
    assert.equal(v.response?.status, status, "recovery_business_http");
    assert.ok(
      !v.request.headers &&
        Object.keys(v.response.headers ?? {}).every((k) =>
          ["location", "server-timing", "content-type", "cf-ray", "x-request-id"].includes(k),
        ),
      "recovery_business_safe_headers",
    );
    return v;
  };
  const obs = report.observations;
  assert.ok(
    obs && ["campaignId", "flowId", "offerId"].every((k) => identifier(obs.fixture?.[k])),
    "recovery_business_fixture_identity",
  );
  const query = raw(obs.clickQuery?.file, /^\/api\/admin\/clicks(?:\?|$)/, 200);
  assert.ok(Array.isArray(query.response.body?.rows), "recovery_click_query_rows");
  const rowFor = (id) => {
    assert.match(id ?? "", UUID, "recovery_business_click_uuid");
    const rows = query.response.body.rows.filter((r) => r.clickId === id);
    assert.equal(rows.length, 1, "recovery_persisted_click_unique");
    for (const field of ["campaignId", "flowId", "offerId"])
      assert.equal(normalized(rows[0][field]), obs.fixture[field], "recovery_click_attribution");
    assert.equal(rows[0].context?.workerVersion, remote.versionId, "recovery_click_installed_version");
    return rows[0];
  };
  const click = (path, id, subid) => {
    const response = raw(path, /^\/c\/[A-Za-z0-9_.-]+(?:\?|$)/, 302);
    const location = new URL(response.response.headers?.location);
    assert.ok(
      ["http:", "https:"].includes(location.protocol) &&
        !location.username &&
        !location.password &&
        ![...location.searchParams.keys()].some((k) => /key|token|secret|password|signature/i.test(k)),
      "recovery_safe_location",
    );
    const ids = location.searchParams.getAll("subid");
    assert.equal(ids.length, 1, "recovery_single_subid");
    if (subid !== undefined) assert.equal(ids[0], subid, "recovery_subid_reference");
    assert.equal(decodeOutboundSubIdToUuid(ids[0]), id, "recovery_subid_decode");
    return { response, row: rowFor(id) };
  };
  const first = click(obs.click?.file, obs.click?.clickId, obs.click?.subid);
  const postback = raw(obs.postback?.file, /^\/api\/postback(?:\?|$)/, 200, "POST");
  assert.ok(
    postback.request.body?.clickId === obs.click.subid &&
      postback.request.body.conversionId === obs.postback.conversionId,
    "recovery_postback_request_identity",
  );
  assert.ok(
    identifier(obs.postback.conversionId) &&
      postback.response.body?.meta?.conversionId === obs.postback.conversionId &&
      postback.response.body.meta.clickId === obs.click.clickId,
    "recovery_postback_attribution",
  );
  const conversions = raw(obs.conversionQuery?.file, /^\/api\/admin\/conversions(?:\?|$)/, 200).response.body?.rows;
  assert.ok(Array.isArray(conversions), "recovery_conversion_query");
  const converted = conversions.filter((r) => r.conversionId === obs.postback.conversionId);
  assert.equal(converted.length, 1, "recovery_conversion_unique");
  assert.equal(converted[0].clickId, obs.click.clickId, "recovery_conversion_click");
  for (const field of ["campaignId", "flowId", "offerId", "landingId", "sourceId"])
    assert.equal(
      normalized(converted[0][field]),
      normalized(first.row[field]),
      "recovery_conversion_persisted_attribution",
    );
  if (obs.asn?.mode === "original-source-real-kv") {
    validateAsnContract(readObservation(obs.asn.file), {
      context,
      gitRead,
      observedAt,
      readBytes: (p) => {
        const path = obs.asn.file.slice(0, obs.asn.file.lastIndexOf("/") + 1) + p;
        readObservation(path);
        return readObservationBytes(path);
      },
    });
    const live = rowFor(obs.asn.liveClickId).requestContext;
    assert.ok(
      Number.isSafeInteger(Number(live?.asn)) &&
        Number(live.asn) > 0 &&
        ["clean", "hosting", "vpn", "tor", "abuse"].includes(live.ip_class) &&
        typeof live.ip_proxy === "boolean" &&
        Number.isFinite(live.ip_score),
      "recovery_asn_live_classification",
    );
  } else {
    const asnQuery = raw(obs.asn?.file, /^\/api\/admin\/clicks(?:\?|$)/, 200).response.body?.rows;
    assert.ok(Array.isArray(asnQuery), "recovery_asn_rows");
    const asnRows = asnQuery.filter((r) => r.clickId === obs.asn.clickId);
    assert.equal(asnRows.length, 1, "recovery_asn_click");
    const asn = asnRows[0].requestContext ?? {};
    assert.ok(
      Number.isInteger(obs.asn.expectedAsn) &&
        obs.asn.expectedAsn > 0 &&
        Number(asn.asn) === obs.asn.expectedAsn &&
        ["dc:asn", "vpn:asn"].includes(obs.asn.expectedReason) &&
        Array.isArray(asn.ip_reason) &&
        asn.ip_reason.includes(obs.asn.expectedReason),
      "recovery_asn_positive_hit",
    );
    same(asnRows[0], rowFor(obs.asn.clickId), "recovery_asn_same_persisted_click");
  }
  const cohort = obs.cacheCohort;
  assert.ok(
    Array.isArray(cohort?.clickIds) && cohort.clickIds.length === 2 && new Set(cohort.clickIds).size === 2,
    "recovery_cache_distinct_clicks",
  );
  let warm = false;
  for (const [i, path] of [cohort.coldFile, cohort.warmFile].entries()) {
    const { response, row } = click(path, cohort.clickIds[i]);
    const timing = response.response.headers["server-timing"] ?? "";
    const cfg = [...timing.matchAll(/(?:^|,)\s*cfg-src:(memo|cache|kv|d1)(?=;|,|$)/g)];
    const cap = [...timing.matchAll(/(?:^|,)\s*cap-src:(memo|cache|kv|d1|none)(?=;|,|$)/g)];
    assert.ok(cfg.length === 1 && cap.length === 1, "recovery_cache_headers");
    warm ||= cap[0][1] !== "d1";
    const expectedD1 = [
      ["cfg-src", cfg[0][1]],
      ["cap-src", cap[0][1]],
    ]
      .filter(([, value]) => value === "d1")
      .map(([name]) => name + ":d1")
      .join(",");
    assert.equal(String(row.context?.d1From ?? ""), expectedD1, "recovery_cache_persistence");
  }
  assert.ok(warm, "recovery_cache_warm_observation");
  validateLandingBusiness(obs.landing, { context, gitRead, readObservation, observedAt });
  // Attachments are hashed but cannot replace the specific observations parsed above.
  const required = {
    "click-persisted": [obs.click.file, obs.clickQuery.file],
    "postback-attributed": [obs.postback.file, obs.conversionQuery.file],
    "query-persisted": [obs.clickQuery.file, obs.conversionQuery.file],
    "cache-cohort": [cohort.coldFile, cohort.warmFile, obs.clickQuery.file],
    "asn-hit": [obs.asn.file],
    "landing-reader-capture": Object.entries(obs.landing)
      .filter(([key]) => key.endsWith("File"))
      .map(([, value]) => value),
  };
  for (const [name, paths] of Object.entries(required)) {
    const check = report.checks.find((c) => c.name === name);
    assert.ok(
      paths.every((p) => used.has(p) && check.evidence.includes(p)),
      "recovery_business_case_binding",
    );
  }
  return true;
}
