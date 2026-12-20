import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { posix } from "node:path";
import vm from "node:vm";
import ts from "typescript";
import { decodeOutboundSubIdToUuid } from "../../../src/lib/crockford-base32.ts";
import { canonical, digest, UUID } from "./local-upload-confirmation-evidence.mjs";

export const LANDING_SCHEMA_FILES = Object.freeze([
  "shared/progression-constants.ts",
  "shared/progression-contract.ts",
  "shared/progression-report-metadata.ts",
  "shared/progression-report-validators.ts",
  "shared/progression-report-contract.ts",
  "shared/click-id.ts",
]);
export const LANDING_CAPTURE_SQL =
  "SELECT e.generation,e.resource_role,e.campaign_id,e.flow_id,e.deployment_id,e.enabled_at,e.disabled_at,d.worker_version_id,d.worker_version_tag,d.release_message,d.evidence,d.verified_at,d.revoked_at FROM progression_capture_epochs e JOIN progression_capture_deployments d ON d.id=e.deployment_id AND d.resource_role=e.resource_role WHERE e.resource_role='production' AND e.campaign_id=? AND e.flow_id=? AND e.disabled_at IS NULL";
const EVENT_COLUMNS = [
  "schema",
  "kind",
  "eventId",
  "clickId",
  "flowId",
  "landingId",
  "actualOfferId",
  "sourceId",
  "occurredAt",
  "flowSchemaRevision",
  "selectionStage",
  "captureGeneration",
  "responseKind",
  "country",
  "device",
  "os",
  "browser",
];
const id = (value) => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value);
const same = (a, b, label) => assert.equal(canonical(a), canonical(b), label);
const sqlText = (text) => (typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "");
export function landingEventsSql(scope) {
  assert.ok(
    id(scope.campaignId) &&
      id(scope.flowId) &&
      UUID.test(scope.clickId) &&
      /^business:[A-Za-z0-9:_-]+$/.test(scope.generation),
    "recovery_landing_sql_scope",
  );
  return `SELECT ${EVENT_COLUMNS.map((name, i) => `blob${i + 1} AS ${name}`).join(",")},index1 AS campaignId,double1 AS count,double2 AS fromLanding,timestamp FROM keitaro_progression_events WHERE index1='${scope.campaignId}' AND blob5='${scope.flowId}' AND blob4='${scope.clickId}' AND blob12='${scope.generation}' ORDER BY timestamp ASC LIMIT 100`;
}
const require = createRequire(import.meta.url);
export function landingSchemas(context, gitRead) {
  const locks = [context.installed.sha, context.tool.sha].map((sha) =>
    JSON.parse(gitRead(["show", `${sha}:package-lock.json`], false)),
  );
  const dependency = locks[0].packages?.["node_modules/zod"];
  assert.ok(
    typeof dependency?.version === "string" && typeof dependency.integrity === "string",
    "recovery_landing_schema_dependency",
  );
  same(dependency, locks[1].packages?.["node_modules/zod"], "recovery_landing_schema_lock");
  assert.equal(require("zod/package.json").version, dependency.version, "recovery_landing_schema_runtime");
  const modules = new Map();
  const load = (path) => {
    assert.ok(LANDING_SCHEMA_FILES.includes(path), "recovery_landing_schema_closure");
    if (modules.has(path)) return modules.get(path).exports;
    const original = gitRead(["show", `${context.installed.sha}:${path}`], false);
    assert.equal(
      digest(original),
      digest(gitRead(["show", `${context.tool.sha}:${path}`], false)),
      "recovery_landing_schema_source",
    );
    const module = { exports: {} };
    modules.set(path, module);
    const code = ts.transpileModule(original, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const localRequire = (name) =>
      name === "zod" ? require("zod") : load(posix.normalize(posix.join(posix.dirname(path), name)) + ".ts");
    vm.runInNewContext(`(function(module,exports,require){${code}\n})`, {}, { timeout: 1000 })(
      module,
      module.exports,
      localRequire,
    );
    return module.exports;
  };
  return { ...load("shared/progression-contract.ts"), ...load("shared/progression-report-contract.ts") };
}

/** Current v1 scope only. Historical smoke or a collector's success boolean is never sufficient. */
export function validateLandingBusiness(obs, { context, gitRead, readObservation, observedAt }) {
  assert.ok(
    obs?.mode === "current-independent-v1" &&
      ["campaignId", "flowId", "landingId", "offerId"].every((k) => id(obs[k])) &&
      UUID.test(obs.clickId) &&
      decodeOutboundSubIdToUuid(obs.subid) === obs.clickId &&
      /^business:[A-Za-z0-9:_-]+$/.test(obs.generation),
    "recovery_landing_scope",
  );
  const remote = context.expectedRemote;
  const raw = (file, origin, path, status, method = "GET") => {
    const v = readObservation(file);
    assert.ok(
      v.request?.origin === origin &&
        v.request.method === method &&
        v.request.path === path &&
        !v.request.headers &&
        v.response?.status === status &&
        Object.keys(v.response.headers ?? {}).every((k) =>
          ["content-type", "location", "server-timing", "cf-ray", "x-request-id"].includes(k),
        ),
      "recovery_landing_http",
    );
    assert.ok(
      Number.isFinite(Date.parse(v.observedAt)) &&
        Date.parse(v.observedAt) >= Date.parse("2026-11-27T01:50:06.261Z") &&
        Date.parse(v.observedAt) <= observedAt,
      "recovery_landing_time",
    );
    return v;
  };
  const base = "https://p.isuyee.com",
    browser = readObservation(obs.browserFile);
  const entry = raw(obs.entryFile, base, `/c/${obs.campaignId}`, 200);
  assert.ok(
    browser.browser === "chromium" &&
      browser.freshContext === true &&
      browser.externalOfferFollowed === false &&
      browser.entryUrl === base + entry.request.path &&
      browser.emittedCtaUrl === browser.clickedCtaUrl,
    "recovery_landing_browser",
  );
  const ctaUrl = new URL(browser.clickedCtaUrl);
  assert.ok(
    ctaUrl.origin === base &&
      !ctaUrl.username &&
      !ctaUrl.password &&
      !ctaUrl.hash &&
      !ctaUrl.search &&
      /^\/cta\/cta1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(ctaUrl.pathname),
    "recovery_landing_cta_v1",
  );
  const hrefs = [...String(entry.response.body).matchAll(/\bhref\s*=\s*["']([^"']+)["']/gi)].map(
    (m) => new URL(m[1].replaceAll("&amp;", "&"), base).href,
  );
  assert.ok(hrefs.includes(ctaUrl.href), "recovery_landing_emitted_link");
  const cta = raw(obs.ctaFile, base, ctaUrl.pathname + ctaUrl.search, 302),
    location = cta.response.headers.location;
  const offerUrl = new URL(location);
  assert.ok(
    offerUrl.origin === "https://example.com" &&
      offerUrl.pathname === "/reader-floor" &&
      !offerUrl.username &&
      !offerUrl.password &&
      !offerUrl.hash &&
      offerUrl.searchParams.getAll("subid").length === 1 &&
      offerUrl.searchParams.get("subid") === obs.subid &&
      offerUrl.searchParams.getAll("cost").length <= 1 &&
      (!offerUrl.searchParams.has("cost") || offerUrl.searchParams.get("cost") === "0") &&
      [...offerUrl.searchParams.keys()].every((key) => ["subid", "cost"].includes(key)),
    "recovery_landing_offer",
  );
  assert.equal(browser.finalLocation, location, "recovery_landing_browser_final");
  assert.ok(Date.parse(entry.observedAt) <= Date.parse(cta.observedAt), "recovery_landing_order");
  const scopeRaw = raw(obs.scopeFile, base, `/api/admin/flows/${obs.flowId}`, 200),
    flow = scopeRaw.response.body?.row;
  assert.ok(
    flow &&
      String(flow.id) === obs.flowId &&
      String(flow.campaign_id) === obs.campaignId &&
      flow.state === "active" &&
      flow.landing_offer_mode === "independent" &&
      Number(flow.collect_clicks) === 1 &&
      UUID.test(flow.schema_revision) &&
      flow.landing_pool?.some((p) => String(p.landing_id) === obs.landingId) &&
      flow.offer_pool?.some((p) => String(p.offer_id) === obs.offerId),
    "recovery_landing_flow",
  );
  const queryFile = (file, route) => {
    const observation = readObservation(file),
      url = new URL(observation.request.path, base);
    assert.equal(url.pathname, route, "recovery_landing_query_route");
    return raw(file, base, url.pathname + url.search, 200);
  };
  const clicks = queryFile(obs.clickQueryFile, "/api/admin/clicks").response.body?.rows;
  assert.ok(Array.isArray(clicks), "recovery_landing_click_rows");
  const matches = clicks.filter((r) => r.clickId === obs.clickId);
  assert.equal(matches.length, 1, "recovery_landing_click_unique");
  const click = matches[0];
  for (const key of ["campaignId", "flowId", "offerId", "landingId"])
    assert.equal(String(click[key]), obs[key], "recovery_landing_click_attribution");
  assert.equal(click.context?.workerVersion, remote.versionId, "recovery_landing_installed_version");
  const postback = raw(obs.postbackFile, base, "/api/postback", 200, "POST");
  assert.ok(
    postback.request.body?.clickId === obs.subid &&
      postback.response.body?.meta?.clickId === obs.clickId &&
      typeof postback.request.body.conversionId === "string" &&
      postback.response.body.meta.conversionId === postback.request.body.conversionId,
    "recovery_landing_postback",
  );
  const conversions = queryFile(obs.conversionQueryFile, "/api/admin/conversions").response.body?.rows;
  assert.ok(Array.isArray(conversions), "recovery_landing_conversion_rows");
  const converted = conversions.filter((r) => r.conversionId === postback.request.body.conversionId);
  assert.equal(converted.length, 1, "recovery_landing_conversion_unique");
  assert.equal(converted[0].clickId, obs.clickId, "recovery_landing_conversion_click");
  for (const key of ["campaignId", "flowId", "offerId", "landingId", "sourceId"])
    assert.equal(String(converted[0][key] ?? ""), String(click[key] ?? ""), "recovery_landing_conversion_attribution");
  const report = queryFile(obs.reportFile, "/api/report/progression"),
    schemas = landingSchemas(context, gitRead);
  assert.ok(
    schemas.progressionResponseSchema.safeParse(report.response.body).success,
    "recovery_landing_report_schema",
  );
  const summary = report.response.body.summary,
    params = new URL(report.request.path, base).searchParams;
  same(
    [...params.keys()].sort(),
    ["campaign_id", "flow_id", "since_iso", "until_iso"],
    "recovery_landing_report_query",
  );
  same(summary.scope, { campaignId: obs.campaignId, flowId: obs.flowId }, "recovery_landing_report_scope");
  for (const [param, value] of Object.entries({
    campaign_id: obs.campaignId,
    flow_id: obs.flowId,
    since_iso: summary.requestedRange.since,
    until_iso: summary.requestedRange.until,
  }))
    assert.equal(params.get(param), value, "recovery_landing_report_range");
  assert.ok(
    summary.capture.state === "available" &&
      summary.capture.generation === obs.generation &&
      summary.capture.evidence === `deployment:${remote.deploymentId}` &&
      summary.coverage.complete === true &&
      summary.queryState === "ready" &&
      summary.source === "ae" &&
      ["lpViews", "lpClicks", "offerVisits"].every((k) => summary.metrics[k].value > 0),
    "recovery_landing_report_available",
  );
  const since = Date.parse(summary.requestedRange.since),
    until = Date.parse(summary.requestedRange.until);
  assert.ok(
    since <= Date.parse(entry.observedAt) &&
      Date.parse(cta.observedAt) < until &&
      until <= Date.parse(report.observedAt),
    "recovery_landing_report_window",
  );
  const capture = raw(
    obs.captureFile,
    "https://api.cloudflare.com",
    `/client/v4/accounts/${remote.accountId}/d1/database/3f392432-adad-40b5-8203-d2ee2c8e7c0b/query`,
    200,
    "POST",
  );
  assert.equal(sqlText(capture.request.body?.sql), sqlText(LANDING_CAPTURE_SQL), "recovery_landing_capture_sql");
  same(capture.request.body.params, [obs.campaignId, obs.flowId], "recovery_landing_capture_params");
  const envelope = capture.response.body;
  assert.ok(
    envelope?.success === true &&
      envelope.result?.length === 1 &&
      envelope.result[0].success === true &&
      envelope.result[0].results?.length === 1,
    "recovery_landing_capture_result",
  );
  const epoch = envelope.result[0].results[0];
  assert.ok(
    epoch.generation === obs.generation &&
      epoch.resource_role === "production" &&
      epoch.campaign_id === obs.campaignId &&
      epoch.flow_id === obs.flowId &&
      epoch.deployment_id === remote.deploymentId &&
      epoch.worker_version_id === remote.versionId &&
      epoch.worker_version_tag === remote.versionTag &&
      epoch.release_message === remote.versionMessage &&
      epoch.evidence === `deployment:${remote.deploymentId}` &&
      epoch.disabled_at === null &&
      epoch.revoked_at === null &&
      Date.parse(epoch.verified_at) <= Date.parse(epoch.enabled_at) &&
      Date.parse(epoch.enabled_at) <= since &&
      Date.parse(capture.observedAt) >= until,
    "recovery_landing_capture_epoch",
  );
  const events = raw(
    obs.eventsFile,
    "https://api.cloudflare.com",
    `/client/v4/accounts/${remote.accountId}/analytics_engine/sql`,
    200,
    "POST",
  );
  assert.equal(sqlText(events.request.body), sqlText(landingEventsSql(obs)), "recovery_landing_events_sql");
  const rows = events.response.body?.data;
  assert.ok(
    Array.isArray(rows) &&
      rows.length >= 2 &&
      rows.length < 100 &&
      new Set(rows.map((r) => r.eventId)).size === rows.length,
    "recovery_landing_events_rows",
  );
  for (const row of rows) {
    const event = {
      ...Object.fromEntries(EVENT_COLUMNS.map((k) => [k, row[k]])),
      campaignId: row.campaignId,
      fromLanding: Number(row.fromLanding) === 1,
    };
    assert.ok(
      schemas.progressionEventSchema.safeParse(event).success &&
        Number(row.count) === 1 &&
        [0, 1].includes(Number(row.fromLanding)),
      "recovery_landing_event_schema",
    );
    for (const [key, value] of Object.entries({
      campaignId: obs.campaignId,
      flowId: obs.flowId,
      landingId: obs.landingId,
      clickId: obs.clickId,
      captureGeneration: obs.generation,
      flowSchemaRevision: flow.schema_revision,
      sourceId: String(click.sourceId ?? ""),
    }))
      assert.equal(row[key], value, "recovery_landing_event_binding");
    const at = Date.parse(row.timestamp.endsWith("Z") ? row.timestamp : row.timestamp.replace(" ", "T") + "Z");
    assert.ok(
      at >= since && at < until && Date.parse(row.occurredAt) >= since && Date.parse(row.occurredAt) < until,
      "recovery_landing_event_time",
    );
  }
  assert.ok(
    rows.some(
      (r) =>
        r.kind === "landing_view" && r.actualOfferId === "" && Number(r.fromLanding) === 0 && r.responseKind === "html",
    ) &&
      rows.some(
        (r) =>
          r.kind === "offer_visit" &&
          r.actualOfferId === obs.offerId &&
          Number(r.fromLanding) === 1 &&
          r.responseKind === "http302",
      ),
    "recovery_landing_real_events",
  );
  return true;
}
