import assert from "node:assert/strict";
import { randomBytes, createHash, createHmac } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { Miniflare, Log, LogLevel } from "miniflare";
import { chromium } from "@playwright/test";
import { experimental_readRawConfig } from "wrangler";

const JOURNAL_NAME = "landing-qa-journal-v1";
const workerName = "keitaro-landing-qa";
const hash = (value) => createHash("sha256").update(value).digest("hex");

export async function assertNoSensitiveBrowserStorage(context, page, sensitive) {
  const persistent = await context.storageState();
  const session = await page.evaluate(() => Object.entries(globalThis.sessionStorage));
  const serialized = JSON.stringify({ persistent, session });
  for (const secret of sensitive) {
    assert.ok(
      !serialized.includes(secret),
      "Sensitive browser storage must remain empty of navigation and receiver credentials",
    );
  }
}

/** Real local QA service only; this never requests a remote tracker or writes Cloudflare resources. */
export async function verifyLocal({ configPath, sourceTree }) {
  const checks = [];
  const report = {
    kind: "landing-qa-local",
    environment: "local-workerd",
    remoteBindings: false,
    mocked: false,
    sourceTree,
    trackerChainTested: false,
    cloudflareJsdTested: false,
    checks,
  };
  let runtime;
  let browser;
  const messages = [];
  const adminToken = randomBytes(32).toString("base64url");
  const receiverToken = randomBytes(32).toString("base64url");
  const subidKey = randomBytes(32);
  const rootClick = randomBytes(16).toString("hex");
  const subidPayload = JSON.stringify({
    campaignId: "22",
    clickId: rootClick,
    flowId: "2",
    issuedAt: new Date().toISOString(),
    landingId: "41",
    offerId: "23",
    sourceId: "3",
    variant: "",
    attributionLocked: true,
  });
  const subid =
    createHmac("sha256", subidKey).update(subidPayload).digest().subarray(0, 16).toString("base64url") +
    "." +
    Buffer.from(subidPayload).toString("base64url");
  const cta = "cte2." + randomBytes(12).toString("base64url") + "." + randomBytes(64).toString("base64url");
  const sensitive = [adminToken, receiverToken, subid, cta, rootClick];
  const check = async (name, action) => {
    try {
      const details = await action();
      checks.push({ name, status: 0, ...details });
      return true;
    } catch (error) {
      // Assertion errors can contain signed credentials in actual/expected. Persist no message or stack.
      let diagnostic = [error?.message ?? "verification_failed", ...messages.slice(-8)].join("\n");
      for (const secret of sensitive) diagnostic = diagnostic.replaceAll(secret, "[redacted]");
      diagnostic = diagnostic.replace(/https?:\/\/[^\s"<>]+/g, "[url]").slice(0, 2048);
      checks.push({ name, status: 1, errorType: error?.name ?? "Error", diagnostic });
      return false;
    }
  };
  class CaptureLog extends Log {
    log(message) {
      messages.push(String(message));
    }
  }
  try {
    const configurationOk = await check("fixed-config-and-artifact", async () => {
      assert.match(sourceTree, /^[a-f0-9]{40}$/);
      const { rawConfig } = experimental_readRawConfig({ config: configPath });
      assert.equal(rawConfig.name, workerName);
      assert.equal(rawConfig.workers_dev, false);
      assert.equal(rawConfig.preview_urls, false);
      assert.equal(rawConfig.logpush, false);
      assert.equal(rawConfig.observability?.enabled, false);
      assert.equal(rawConfig.observability?.logs?.enabled, false);
      assert.equal(rawConfig.observability?.logs?.invocation_logs, false);
      assert.equal(rawConfig.observability?.traces?.enabled, false);
      assert.equal(rawConfig.observability?.issues?.enabled, false);
      assert.equal(rawConfig.observability?.redact_query_string, true);
      assert.equal(rawConfig.version_metadata?.binding, "CF_VERSION_METADATA");
      assert.deepEqual(rawConfig.durable_objects?.bindings, [{ name: "QA_JOURNAL", class_name: "LandingQaJournal" }]);
      assert.deepEqual(rawConfig.migrations, [{ tag: "landing-qa-v1", new_sqlite_classes: ["LandingQaJournal"] }]);
      assert.deepEqual(rawConfig.routes, [{ pattern: "landing-qa.isuyee.com", custom_domain: true }]);
      assert.deepEqual(rawConfig.secrets?.required, ["QA_ADMIN_TOKEN", "QA_RECEIVER_TOKEN"]);
      for (const forbidden of [
        "d1_databases",
        "analytics_engine_datasets",
        "kv_namespaces",
        "queues",
        "services",
        "r2_buckets",
        "triggers",
        "tail_consumers",
        "dispatch_namespaces",
        "containers",
        "unsafe",
      ]) {
        assert.equal(rawConfig[forbidden], undefined);
      }
      const bundlePath = resolve(dirname(configPath), rawConfig.main);
      const bundle = await readFile(bundlePath, "utf8");
      assert.ok(bundle.length > 1000 && Buffer.byteLength(bundle) < 1024 * 1024);
      assert.doesNotMatch(bundle, /console\.(?:log|error|warn|info|debug)\s*\(/);
      report.artifactSha256 = hash(bundle);
      report.artifactConfigSha256 = hash(await readFile(configPath));
      runtime = new Miniflare({
        host: "127.0.0.1",
        port: 0,
        cf: false,
        logRequests: false,
        telemetry: { enabled: false },
        enableDevRegistry: false,
        unsafeInspectDurableObjects: true,
        log: new CaptureLog(LogLevel.VERBOSE),
        handleStructuredLogs: (entry) => {
          messages.push(entry.message);
        },
        workers: [
          {
            config: {
              name: workerName,
              compatibilityDate: rawConfig.compatibility_date,
              manifest: { mainModule: "worker.js", modules: { "worker.js": { type: "esm", contents: bundle } } },
              env: {
                QA_JOURNAL: { type: "durable-object", worker: workerName, exportName: "LandingQaJournal" },
                QA_ADMIN_TOKEN: { type: "json", value: adminToken },
                QA_RECEIVER_TOKEN: { type: "json", value: receiverToken },
                CF_VERSION_METADATA: { type: "json", value: { id: "local-workerd", tag: "local-only" } },
              },
              exports: { LandingQaJournal: { type: "durable-object", storage: "sqlite" } },
            },
          },
        ],
      });
      await runtime.ready;
      return { logsDisabled: true, fixedSqliteObjects: 1, artifactSha256: report.artifactSha256 };
    });
    if (!configurationOk) return report;
    const base = (await runtime.ready).origin;
    const localFetch = (path, init = {}) => runtime.dispatchFetch(base + path, init);
    const auth = { authorization: "Bearer " + adminToken };
    const manifest = {
      run: "local-smoke",
      ttlSeconds: 3600,
      cases: [
        { id: "browser" },
        { id: "capacity" },
        { id: "campaign", receiver: { method: "POST", outcome: "success", scope: "campaign" } },
        { id: "source-failure", receiver: { method: "GET", outcome: "failure", scope: "source" } },
      ],
    };
    const create = (input = manifest) =>
      localFetch("/admin/runs", {
        method: "POST",
        headers: { ...auth, "content-type": "application/json" },
        body: JSON.stringify(input),
      });
    const read = async () => {
      const response = await localFetch("/admin/runs/local-smoke", { headers: auth });
      assert.equal(response.status, 200);
      return response.json();
    };
    const sqliteOk = await check("workerd-sqlite", async () => {
      assert.equal((await localFetch("/unknown")).status, 404);
      assert.equal((await localFetch("/admin/runs", { method: "POST", body: "{}" })).status, 401);
      assert.equal((await localFetch("/lp/missing/case?_cta=one&_cta=two")).status, 400);
      assert.equal((await localFetch("/offer/missing/case?subid=invalid")).status, 400);
      assert.deepEqual(await runtime.listDurableObjectIds("LandingQaJournal", workerName), []);
      assert.equal((await create()).status, 201);
      assert.equal((await create()).status, 200);
      assert.equal((await create({ ...manifest, ttlSeconds: 4000 })).status, 409);
      assert.equal((await localFetch("/lp/local-smoke/missing?_cta=" + cta)).status, 404);
      assert.equal((await localFetch("/lp/local-smoke/browser?_cta=" + cta)).status, 200);
      await runtime.unsafeEvictDurableObject(workerName, "LandingQaJournal", { name: JOURNAL_NAME });
      assert.equal((await read()).eventCount, 1);
      const sqlite = await runtime.unsafeGetDurableObjectStorage(workerName, "LandingQaJournal", {
        name: JOURNAL_NAME,
      });
      const tables = await sqlite.exec("SELECT name FROM sqlite_master WHERE type='table'");
      for (const table of ["qa_runs", "qa_cases", "qa_events", "qa_budget"])
        assert.ok(tables.some((row) => row.name === table));
      const concurrent = await Promise.all(
        Array.from({ length: 65 }, () => localFetch("/lp/local-smoke/capacity?_cta=" + cta)),
      );
      assert.equal(concurrent.filter((response) => response.status === 200).length, 64);
      assert.equal(concurrent.filter((response) => response.status === 429).length, 1);
      const params = new URLSearchParams({
        key: receiverToken,
        click_id: rootClick,
        conversion_id: "local-conversion",
        campaign_id: "22",
        offer_id: "23",
        status: "sale",
        revenue: "1.25",
      });
      assert.equal(
        (
          await localFetch("/receive/local-smoke/campaign", {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: params.toString(),
          })
        ).status,
        200,
      );
      assert.equal((await localFetch("/receive/local-smoke/source-failure?" + params)).status, 503);
      assert.equal((await localFetch("/receive/local-smoke/campaign?" + params)).status, 405);
      assert.equal((await runtime.listDurableObjectIds("LandingQaJournal", workerName)).length, 1);
      const before = await read();
      const serialized = JSON.stringify(before);
      for (const secret of sensitive) assert.ok(!serialized.includes(secret));
      return {
        realSqlite: true,
        survivedEviction: true,
        concurrentAccepted: 64,
        concurrentRejected: 1,
        receiverCampaignStatus: 200,
        receiverSourceFailureStatus: 503,
        fixedObjectCount: 1,
      };
    });
    if (!sqliteOk) return report;
    await check("browser-navigation", async () => {
      browser = await chromium.launch({ headless: true });
      const context = await browser.newContext();
      const page = await context.newPage();
      const observedOrigins = new Set();
      page.on("console", (entry) => {
        messages.push(entry.text());
      });
      page.on("request", (request) => {
        observedOrigins.add(new URL(request.url()).origin);
      });
      const response = await page.goto(base + "/lp/local-smoke/browser?_cta=" + cta, { waitUntil: "networkidle" });
      assert.equal(response.status(), 200);
      assert.equal(await page.locator("#offer-link").getAttribute("href"), "https://p.isuyee.com/cta/" + cta);
      assert.equal(await page.locator("#offer-link").getAttribute("rel"), "noreferrer");
      assert.equal(new URL(page.url()).search, "");
      await assertNoSensitiveBrowserStorage(context, page, sensitive);
      const offer = await page.goto(base + "/offer/local-smoke/browser?subid=" + subid, { waitUntil: "networkidle" });
      assert.equal(offer.status(), 200);
      assert.equal(await page.locator("#offer-arrived").count(), 1);
      const inMemory = await page.evaluate(() => globalThis.__landingQa?.subid);
      assert.equal(inMemory, subid);
      const [signature, payload] = inMemory.split(".");
      assert.equal(
        createHmac("sha256", subidKey)
          .update(Buffer.from(payload, "base64url"))
          .digest()
          .subarray(0, 16)
          .toString("base64url"),
        signature,
      );
      assert.equal(new URL(page.url()).search, "");
      assert.ok(!(await page.content().then((content) => content.includes(subid))));
      await assertNoSensitiveBrowserStorage(context, page, sensitive);
      assert.deepEqual([...observedOrigins], [base]);
      const record = await read();
      const arrivals = record.events.filter((event) => event.caseId === "browser");
      assert.equal(arrivals.length, 3);
      assert.equal(arrivals.at(-1).kind, "offer");
      assert.equal(arrivals.at(-1).facts.referrerPresent, false);
      for (const secret of sensitive) assert.ok(!JSON.stringify(record).includes(secret));
      await context.close();
      return {
        chromium: true,
        fixedCtaHref: true,
        noTrackerRequests: true,
        offerSubidInMemoryOnly: true,
        browserStorageChecked: ["cookies", "localStorage", "sessionStorage"],
        noReferrerAtOffer: true,
        queryRemovedFromHistory: true,
        navigationScope: "QA pages only; tracker chain is a separate remote acceptance",
      };
    });
    await check("expired-read-only-and-no-sensitive-logs", async () => {
      const sqlite = await runtime.unsafeGetDurableObjectStorage(workerName, "LandingQaJournal", {
        name: JOURNAL_NAME,
      });
      const before = (await read()).eventCount;
      await sqlite.exec("UPDATE qa_runs SET expires_at=0 WHERE run=?", manifest.run);
      assert.equal((await localFetch("/lp/local-smoke/browser?_cta=" + cta)).status, 410);
      assert.equal((await read()).eventCount, before);
      const combined = messages.join("\n");
      for (const secret of sensitive) assert.ok(!combined.includes(secret));
      return {
        expiredStillReadable: true,
        expiredWritesRejected: true,
        requestLogging: false,
        sensitiveValuesFoundInCapturedRuntimeAndBrowserLogs: false,
      };
    });
    return report;
  } finally {
    await browser?.close().catch(() => {
      checks.push({ name: "browser-cleanup", status: 1 });
    });
    await runtime?.dispose().catch(() => {
      checks.push({ name: "runtime-cleanup", status: 1 });
    });
  }
}

async function main() {
  let report;
  const outputPath = process.env.QA_STAGE_EVIDENCE_FILE;
  try {
    if (!process.env.QA_STAGE_ARTIFACT_CONFIG || !outputPath || !process.env.QA_STAGE_TREE)
      throw Error("missing stage inputs");
    report = await verifyLocal({
      configPath: resolve(process.env.QA_STAGE_ARTIFACT_CONFIG),
      sourceTree: process.env.QA_STAGE_TREE,
    });
  } catch (error) {
    report = {
      kind: "landing-qa-local",
      environment: "local-workerd",
      remoteBindings: false,
      mocked: false,
      sourceTree: process.env.QA_STAGE_TREE ?? null,
      trackerChainTested: false,
      checks: [{ name: "verification-runtime", status: 1, errorType: error?.name ?? "Error" }],
    };
  }
  if (outputPath) {
    await mkdir(dirname(resolve(outputPath)), { recursive: true });
    await writeFile(resolve(outputPath), JSON.stringify(report, null, 2) + "\n", "utf8");
  }
  console.log(JSON.stringify(report, null, 2));
  process.exitCode =
    report.checks.every((check) => check.status === 0) &&
    ["workerd-sqlite", "browser-navigation", "expired-read-only-and-no-sensitive-logs"].every((name) =>
      report.checks.some((check) => check.name === name && check.status === 0),
    )
      ? 0
      : 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
