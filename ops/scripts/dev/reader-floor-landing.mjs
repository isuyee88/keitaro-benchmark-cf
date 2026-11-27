import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const BASE = "https://p.isuyee.com";
const ACCOUNT = "d1215a30b84b673ef0367010b0e78c10";
const VERSION = "08cf8f61-8845-44d9-a1cc-1bb5e7bb0fbc";
const TAG = "gh-3eaad254fd6957fae919115dfabd561494315144";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const headersOf = (headers) =>
  Object.fromEntries(
    ["content-type", "location", "server-timing", "cf-ray"]
      .filter((key) => headers[key] !== undefined)
      .map((key) => [key, headers[key]]),
  );
export const captureSql =
  "SELECT e.generation,e.resource_role,e.campaign_id,e.flow_id,e.deployment_id,e.enabled_at,e.disabled_at,d.worker_version_id,d.worker_version_tag,d.release_message,d.evidence,d.verified_at,d.revoked_at FROM progression_capture_epochs e JOIN progression_capture_deployments d ON d.id=e.deployment_id AND d.resource_role=e.resource_role WHERE e.resource_role='production' AND e.campaign_id=? AND e.flow_id=? AND e.disabled_at IS NULL";
export function eventsSql(scope) {
  assert.ok(
    [scope.campaignId, scope.flowId].every((value) => typeof value === "string" && /^[1-9][0-9]{0,19}$/.test(value)) &&
      UUID.test(scope.clickId) &&
      /^business:[A-Za-z0-9:_-]+$/.test(scope.generation),
    "Invalid event scope",
  );
  const columns = [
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
  return `SELECT ${columns.map((name, i) => `blob${i + 1} AS ${name}`).join(",")},index1 AS campaignId,double1 AS count,double2 AS fromLanding,timestamp FROM keitaro_progression_events WHERE index1='${scope.campaignId}' AND blob5='${scope.flowId}' AND blob4='${scope.clickId}' AND blob12='${scope.generation}' ORDER BY timestamp ASC LIMIT 100`;
}
export function checkedCta(value) {
  const url = new URL(value);
  assert.ok(
    url.origin === BASE &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      /^\/cta\/cta1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(url.pathname),
    "Invalid emitted v1 CTA",
  );
  return url.href;
}
export function assertLandingEvidence({ scope, events, click, conversion, summary }) {
  assert.ok(click && conversion, "Landing attribution unavailable");
  for (const key of ["campaignId", "flowId", "offerId", "landingId", "clickId"])
    assert.equal(String(click[key]), scope[key]);
  assert.equal(click.context?.workerVersion, VERSION);
  for (const key of ["campaignId", "flowId", "offerId", "landingId", "clickId", "sourceId"])
    assert.equal(String(conversion[key] ?? ""), String(click[key] ?? ""));
  assert.deepEqual(summary?.scope, { campaignId: scope.campaignId, flowId: scope.flowId });
  assert.ok(
    summary.capture?.state === "available" &&
      summary.capture.generation === scope.generation &&
      summary.coverage?.complete === true &&
      summary.queryState === "ready" &&
      summary.source === "ae",
    "Capture report unavailable",
  );
  assert.ok(
    ["lpViews", "lpClicks", "offerVisits"].every(
      (key) => summary.metrics?.[key]?.state === "available" && summary.metrics[key].value > 0,
    ),
    "Missing progression metrics",
  );
  assert.ok(Array.isArray(events) && events.length >= 2 && events.length < 100, "Missing raw progression events");
  for (const event of events) {
    for (const key of ["campaignId", "flowId", "landingId", "clickId"]) assert.equal(event[key], scope[key]);
    assert.equal(event.schema, "progression.v1");
    assert.equal(event.captureGeneration, scope.generation);
    assert.equal(event.flowSchemaRevision, scope.schemaRevision);
    assert.equal(Number(event.count), 1);
  }
  assert.ok(
    events.some(
      (e) =>
        e.kind === "landing_view" && e.actualOfferId === "" && Number(e.fromLanding) === 0 && e.responseKind === "html",
    ),
    "Missing real Landing view",
  );
  assert.ok(
    events.some(
      (e) =>
        e.kind === "offer_visit" &&
        e.actualOfferId === scope.offerId &&
        Number(e.fromLanding) === 1 &&
        e.responseKind === "http302",
    ),
    "Missing real CTA offer visit",
  );
}

export function landingEvidenceReady(observations) {
  try {
    assertLandingEvidence(observations);
    return true;
  } catch (error) {
    if (error.code !== "ERR_ASSERTION") throw error;
    return false;
  }
}

function installedClock(health) {
  const time = Date.parse(health.body?.ts);
  assert.ok(
    health.status === 200 &&
      health.body.cloudflareVersion?.id === VERSION &&
      health.body.cloudflareVersion.tag === TAG &&
      Number.isFinite(time),
    "Installed server clock unavailable",
  );
  return time;
}

export function checkBrowserJournal(dir, clickIdentity) {
  const file = join(dir, "landing-browser-journal.json");
  const expected = ["landing-entry.json", "landing-cta.json", "landing-browser.json"];
  if (!existsSync(file)) {
    assert.ok(
      expected.every((name) => !existsSync(join(dir, name))),
      "Unjournaled browser evidence; reconcile before replay",
    );
    return;
  }
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(saved.status, "complete", "Uncertain browser journey; reconcile recorded scope before replay");
  assert.deepEqual(
    saved.files.map((entry) => entry.path).sort(),
    [...expected].sort(),
    "Unexpected browser evidence manifest",
  );
  const [entry, cta, browser] = expected.map((name) => {
    const manifest = saved.files.find(({ path }) => path === name);
    const bytes = readFileSync(join(dir, name));
    assert.ok(digest(bytes) === manifest.sha256 && bytes.length === manifest.bytes, "Browser evidence changed");
    return JSON.parse(bytes);
  });
  const identity = clickIdentity(cta.response.headers.location);
  assert.ok(
    saved.journey.entryFile === expected[0] &&
      saved.journey.ctaFile === expected[1] &&
      saved.journey.browserFile === expected[2] &&
      saved.journey.clickId === identity.clickId &&
      saved.journey.subid === identity.subid &&
      entry.request.path === `/c/${saved.scope.campaignId}` &&
      browser.entryUrl === BASE + entry.request.path &&
      checkedCta(browser.clickedCtaUrl) === BASE + cta.request.path &&
      browser.emittedCtaUrl === browser.clickedCtaUrl &&
      browser.finalLocation === cta.response.headers.location,
    "Journaled browser journey mismatch",
  );
  return { ...saved, ctaObservedAt: cta.observedAt };
}

/** A single synthetic v1 scope. Requests never alter release registration or ingestion watermarks. */
export async function collectLandingContract({
  request,
  dir,
  run,
  caseId,
  installedRoot,
  clickIdentity,
  cloudflareToken,
  sanitizeRecord,
  replaceJournal,
}) {
  assert.ok(cloudflareToken, "Cloudflare read credential unavailable");
  const saved = checkBrowserJournal(dir, clickIdentity);
  const files = [];
  function record(name, value) {
    assert.match(name, /^[a-zA-Z0-9-]+$/);
    const filename = `${name}.json`,
      bytes = Buffer.from(JSON.stringify(sanitizeRecord(value), null, 2) + "\n");
    writeFileSync(join(dir, filename), bytes, { flag: "wx", mode: 0o600 });
    files.push({ path: filename, sha256: digest(bytes), bytes: bytes.length });
    return filename;
  }
  async function cloudRead(name, path, body) {
    const response = await fetch("https://api.cloudflare.com" + path, {
      method: "POST",
      headers: {
        authorization: `Bearer ${cloudflareToken}`,
        "content-type": typeof body === "string" ? "text/plain" : "application/json",
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(25000),
    });
    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
    const result = { status: response.status, headers: headersOf(Object.fromEntries(response.headers)), body: data };
    assert.equal(response.status, 200, "Cloudflare read failed");
    const file = record(name, {
      observedAt: new Date().toISOString(),
      request: { method: "POST", origin: "https://api.cloudflare.com", path, body },
      response: result,
    });
    return { file, result };
  }
  async function create(kind, body) {
    const result = await request(`landing-create-${kind}`, `/api/admin/${kind}`, {
      method: "POST",
      body,
      sideEffect: true,
    });
    assert.ok(
      result.status === 201 && result.body.ok && /^[1-9][0-9]*$/.test(String(result.body.row?.id)),
      "Landing fixture creation failed",
    );
    return String(result.body.row.id);
  }
  const offerId = await create("offers", {
    name: `${caseId}-lp-offer`,
    url: "https://example.com/reader-floor?subid={subid}",
    status: "active",
    offer_type: "redirect",
    redirect_type: "302",
    payout: 0,
  });
  const landingId = await create("landings", {
    name: `${caseId}-lp`,
    type: "local",
    state: "active",
    html: '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Reader floor validation</title></head><body><h1>Reader floor validation</h1><a id="continue" href="{offer}">Continue</a></body></html>',
  });
  const campaignId = await create("campaigns", {
    name: `${caseId}-lp-campaign`,
    state: "active",
    default_offer_id: offerId,
    cost: 0,
  });
  const flowId = await create("flows", {
    name: `${caseId}-lp-flow`,
    campaign_id: campaignId,
    state: "active",
    collect_clicks: 1,
    landing_offer_mode: "independent",
    offer_selection: "before_click",
    landing_pool: [{ landing_id: landingId, weight: 100, position: 0 }],
    offer_pool: [{ offer_id: offerId, weight: 100, position: 0 }],
  });
  const scopeName = `landing-scope-${run}`;
  const flow = await request(scopeName, `/api/admin/flows/${flowId}`);
  assert.ok(
    flow.status === 200 &&
      flow.body.row?.landing_offer_mode === "independent" &&
      flow.body.row.state === "active" &&
      UUID.test(flow.body.row.schema_revision),
    "Landing scope changed",
  );
  const enabled = await request(
    "landing-capture-enable-configured",
    `/api/admin/analytics/progression/capture/${campaignId}/${flowId}/enable`,
    { method: "POST", sideEffect: true },
  );
  assert.ok(enabled.status === 200 && enabled.body.ok === true, "Scope capture enable failed");
  const capturePath = `/client/v4/accounts/${ACCOUNT}/d1/database/3f392432-adad-40b5-8203-d2ee2c8e7c0b/query`;
  const before = await cloudRead(`landing-capture-before-${run}`, capturePath, {
    sql: captureSql,
    params: [campaignId, flowId],
  });
  const epochs = before.result.body?.result?.[0]?.results;
  assert.ok(before.result.body.success === true && epochs?.length === 1, "Capture epoch unavailable");
  const epoch = epochs[0];
  assert.ok(
    epoch.worker_version_id === VERSION &&
      epoch.worker_version_tag === TAG &&
      epoch.deployment_id === "0f1e3d9e-ec98-4e2e-8fbe-02bf7dab7ecc" &&
      epoch.evidence === `deployment:${epoch.deployment_id}` &&
      epoch.campaign_id === campaignId &&
      epoch.flow_id === flowId &&
      epoch.resource_role === "production" &&
      Date.parse(epoch.verified_at) <= Date.parse(epoch.enabled_at) &&
      epoch.revoked_at === null &&
      epoch.disabled_at === null &&
      /^business:/.test(epoch.generation),
    "Capture identity mismatch",
  );
  // Analytics Engine stores event timestamps at whole-second precision.
  const since = new Date(Math.ceil(Date.parse(epoch.enabled_at) / 1000) * 1000).toISOString();
  const scope = {
    campaignId,
    flowId,
    landingId,
    offerId,
    generation: epoch.generation,
    schemaRevision: flow.body.row.schema_revision,
  };
  const journalFile = join(dir, "landing-browser-journal.json");
  let journey, ctaObservedAt;
  if (saved) {
    assert.deepEqual(saved.scope, scope, "Browser journey scope changed");
    files.push(...saved.files);
    journey = saved.journey;
    ctaObservedAt = saved.ctaObservedAt;
  } else {
    const require = createRequire(join(installedRoot, "package.json"));
    const { chromium } = require("playwright");
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ serviceWorkers: "block" });
      const page = await context.newPage();
      page.setDefaultTimeout(30000);
      const blocked = new Set();
      await context.route("**/*", async (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== BASE) {
          blocked.add(url.origin);
          await route.abort();
          return;
        }
        await route.continue();
      });
      writeFileSync(
        journalFile,
        JSON.stringify({ status: "pending", scope, startedAt: new Date().toISOString() }, null, 2) + "\n",
        { flag: "wx", mode: 0o600 },
      );
      const health = await request(`landing-entry-clock-${run}`, "/api/health", { auth: false });
      const workerNow = installedClock(health);
      const wait = Math.max(Date.parse(since) - workerNow, Date.parse(since) - Date.now());
      assert.ok(wait <= 10000, "Capture epoch not yet close to the Worker and local clocks");
      if (wait >= 0) await new Promise((resolve) => setTimeout(resolve, wait + 1));
      const entry = await page.goto(`${BASE}/c/${campaignId}`, { waitUntil: "domcontentloaded" });
      assert.equal(entry?.status(), 200, "Landing entry failed");
      const entryRaw = {
        observedAt: new Date().toISOString(),
        request: { method: "GET", origin: BASE, path: `/c/${campaignId}` },
        response: { status: entry.status(), headers: headersOf(await entry.allHeaders()), body: await entry.text() },
      };
      const entryFile = record("landing-entry", entryRaw);
      const link = page.locator("#continue");
      const emittedCtaUrl = checkedCta(await link.getAttribute("href"));
      const [cta] = await Promise.all([
        page.waitForResponse((response) => response.url() === emittedCtaUrl && response.request().method() === "GET"),
        link.click({ noWaitAfter: true }),
      ]);
      assert.equal(cta.status(), 302, "CTA continuation failed");
      const ctaHeaders = headersOf(await cta.allHeaders());
      const identity = clickIdentity(ctaHeaders.location);
      ctaObservedAt = new Date().toISOString();
      const ctaFile = record("landing-cta", {
        observedAt: ctaObservedAt,
        request: { method: "GET", origin: BASE, path: new URL(cta.url()).pathname },
        response: { status: 302, headers: ctaHeaders, body: "" },
      });
      const browserFile = record("landing-browser", {
        observedAt: new Date().toISOString(),
        browser: "chromium",
        freshContext: true,
        entryUrl: `${BASE}/c/${campaignId}`,
        emittedCtaUrl,
        clickedCtaUrl: cta.url(),
        finalLocation: ctaHeaders.location,
        externalOfferFollowed: false,
        blockedExternalRequests: [...blocked],
      });
      journey = { ...identity, since, entryFile, ctaFile, browserFile };
      const journeyFiles = files.filter((file) => [entryFile, ctaFile, browserFile].includes(file.path));
      replaceJournal(journalFile, { status: "complete", scope, journey, files: journeyFiles });
    } finally {
      await browser.close();
    }
  }
  const fullScope = { ...scope, clickId: journey.clickId };
  const conversionId = `${caseId}-lp-conversion`;
  const postback = await request("landing-postback", "/api/postback", {
    method: "POST",
    auth: false,
    postback: true,
    sideEffect: true,
    body: { clickId: journey.subid, conversionId, status: "sale", revenue: 0 },
  });
  assert.ok(postback.status === 200 && postback.body.meta?.clickId === journey.clickId, "Landing postback failed");
  const conversionName = `landing-conversion-query-${run}`;
  const conversions = await request(
    conversionName,
    `/api/admin/conversions?since_iso=${encodeURIComponent(since)}&conversion_id=${encodeURIComponent(conversionId)}&limit=1`,
  );
  const conversion = conversions.body.rows?.find((row) => row.conversionId === conversionId);
  let click, summary, events, clickQueryFile, reportFile, eventsFile, until;
  for (let attempt = 0; attempt < 12; attempt++) {
    const clickName = `landing-click-query-${run}-${attempt}`;
    const clicks = await request(
      clickName,
      `/api/admin/clicks?since_iso=${encodeURIComponent(since)}&campaign_id=${campaignId}&limit=200`,
    );
    click = clicks.body.rows?.find((row) => row.clickId === journey.clickId);
    clickQueryFile = `${clickName}.json`;
    const health = await request(`landing-clock-${run}-${attempt}`, "/api/health", { auth: false });
    const workerNow = installedClock(health);
    until = health.body.ts;
    // The reader compares Worker report bounds with the actual local observation timestamps.
    const skew = workerNow - Date.now();
    if (skew > 10000) throw Error("Local clock differs from installed Worker by more than 10 seconds");
    if (workerNow <= Date.parse(ctaObservedAt)) {
      await new Promise((resolve) => setTimeout(resolve, 5000));
      continue;
    }
    if (skew > 0) await new Promise((resolve) => setTimeout(resolve, skew + 1));
    const reportName = `landing-report-${run}-${attempt}`;
    const report = await request(
      reportName,
      `/api/report/progression?campaign_id=${campaignId}&flow_id=${flowId}&since_iso=${encodeURIComponent(since)}&until_iso=${encodeURIComponent(until)}`,
    );
    summary = report.body.summary;
    reportFile = `${reportName}.json`;
    const eventRead = await cloudRead(
      `landing-events-${run}-${attempt}`,
      `/client/v4/accounts/${ACCOUNT}/analytics_engine/sql`,
      eventsSql(fullScope),
    );
    events = eventRead.result.body?.data;
    eventsFile = eventRead.file;
    if (landingEvidenceReady({ scope: fullScope, events, click, conversion, summary })) break;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  assertLandingEvidence({ scope: fullScope, events, click, conversion, summary });
  const after = await cloudRead(`landing-capture-after-${run}`, capturePath, {
    sql: captureSql,
    params: [campaignId, flowId],
  });
  assert.deepEqual(after.result.body?.result?.[0]?.results, epochs, "Capture epoch changed during collection");
  const observation = {
    mode: "current-independent-v1",
    campaignId,
    flowId,
    landingId,
    offerId,
    clickId: journey.clickId,
    subid: journey.subid,
    generation: epoch.generation,
    entryFile: journey.entryFile,
    ctaFile: journey.ctaFile,
    browserFile: journey.browserFile,
    scopeFile: `${scopeName}.json`,
    captureFile: after.file,
    reportFile,
    eventsFile,
    clickQueryFile,
    postbackFile: "landing-postback.json",
    conversionQueryFile: `${conversionName}.json`,
  };
  return {
    observation,
    files,
    evidence: Object.entries(observation)
      .filter(([key]) => key.endsWith("File"))
      .map(([, value]) => value),
  };
}
