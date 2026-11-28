import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import ts from "typescript";
import { openJournal, verifyBindings } from "./shared-flow-stage.mjs";
import { allowedBrowserRequest, validBase } from "./logs-stage.mjs";
import { digest, durableJson, readSafeBytes } from "./local-upload-confirmation-evidence.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const need = (condition) => {
  if (!condition) throw new Error("history_check_failed");
};
const id = (value) => typeof value === "string" && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function validateFixture(value) {
  need(value && [value.campaignId, value.flowId, value.offerId].every(id));
  const target = new URL(value.expectedLocationOrigin);
  need(
    target.protocol === "https:" &&
      !target.username &&
      !target.password &&
      target.origin === value.expectedLocationOrigin,
  );
  need(/^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(value.tokenParam));
  return value;
}
export function verifyHistory(value, transactionId) {
  need(
    value?.ok === true &&
      value.conversionId === transactionId &&
      value.nextBeforeId === null &&
      value.rows?.length === 2,
  );
  const [latest, first] = value.rows;
  need(Number.isSafeInteger(latest.id) && Number.isSafeInteger(first.id) && latest.id > first.id && first.id > 0);
  need(
    [latest, first].every(
      (row) => row.source === "postback" && Number.isFinite(Date.parse(row.observedAt)) && row.toStatus === "approved",
    ),
  );
  need(
    first.fromStatus === null &&
      first.fromConversionType === null &&
      first.fromStatusRaw === null &&
      first.toConversionType === "lead" &&
      first.toStatusRaw === "lead",
  );
  need(
    latest.fromStatus === "approved" &&
      latest.fromConversionType === "lead" &&
      latest.fromStatusRaw === "lead" &&
      latest.toConversionType === "sale" &&
      latest.toStatusRaw === "sale",
  );
  return true;
}
export function verifyRedirect(location, fixture) {
  const target = new URL(location);
  need(target.origin === fixture.expectedLocationOrigin && !target.username && !target.password);
  const credentials = target.searchParams.getAll(fixture.tokenParam);
  need(credentials.length === 1 && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(credentials[0]));
  return credentials[0];
}
export function bindingSnapshot(config, bytes) {
  const remote = JSON.parse(bytes);
  verifyBindings(config, remote);
  return {
    sha256: digest(bytes),
    name: remote.name,
    environment: remote.vars.ENVIRONMENT,
    resources: Object.fromEntries(
      [
        ["d1_databases", "database_id"],
        ["kv_namespaces", "id"],
        ["analytics_engine_datasets", "dataset"],
      ].map(([collection, key]) => [
        collection,
        remote[collection].map((entry) => ({ binding: entry.binding, [key]: entry[key], remote: entry.remote })),
      ]),
    ),
  };
}
export function verifyBindingSnapshot(snapshot, bytes) {
  need(snapshot.sha256 === digest(bytes));
}
export function verifyImport(row, history, runId) {
  const transactionId = `history-import-${runId}`;
  need(
    row.conversionId === transactionId &&
      row.clickId === `unlinked-${runId}` &&
      row.status === "approved" &&
      row.conversionType === "lead" &&
      row.statusRaw === "lead" &&
      row.clickDatetime === null,
  );
  need(
    history.ok === true &&
      history.conversionId === transactionId &&
      history.rows?.length === 1 &&
      history.nextBeforeId === null,
  );
  const observation = history.rows[0];
  need(
    Number.isSafeInteger(observation.id) &&
      observation.id > 0 &&
      observation.source === "import" &&
      observation.fromStatus === null &&
      observation.fromConversionType === null &&
      observation.fromStatusRaw === null &&
      observation.toStatus === "approved" &&
      observation.toConversionType === "lead" &&
      observation.toStatusRaw === "lead" &&
      Number.isFinite(Date.parse(observation.observedAt)),
  );
}
const transactionFilters = (transactionId) =>
  JSON.stringify([{ field: "conversionId", operator: "EQUALS", values: [transactionId] }]);
export function allowedHistoryRequest(base, request, scope) {
  const url = new URL(request.url());
  if (url.origin !== base || url.username || url.password || request.method() !== "GET") return false;
  const keys = [...url.searchParams.keys()];
  if (new Set(keys).size !== keys.length) return false;
  if (request.resourceType() === "document") {
    return (
      url.pathname === "/reports/conversions" &&
      keys.every((key) => ["range", "filters"].includes(key)) &&
      url.searchParams.get("range") === "7d" &&
      url.searchParams.get("filters") === transactionFilters(scope.transactionId)
    );
  }
  if (url.pathname === "/api/admin/conversions") {
    return (
      ["fetch", "xhr"].includes(request.resourceType()) &&
      keys.every((key) => ["since_iso", "until_iso", "filters", "limit", "context_snapshot_iso"].includes(key)) &&
      url.searchParams.get("filters") === transactionFilters(scope.transactionId) &&
      Number.isFinite(Date.parse(url.searchParams.get("since_iso"))) &&
      /^[1-9]\d?$|^100$/.test(url.searchParams.get("limit") ?? "")
    );
  }
  if (/^\/api\/admin\/(?:conversions|clicks)(?:\/|$)/.test(url.pathname)) {
    return (
      ["fetch", "xhr"].includes(request.resourceType()) &&
      url.pathname === `/api/admin/conversions/${scope.conversionId}/history` &&
      url.search === "?limit=50"
    );
  }
  if (request.resourceType() === "image" && /^\/icons\/flags\/[a-z]{2}\.svg$/.test(url.pathname) && !url.search)
    return true;
  return allowedBrowserRequest(base, request);
}
export async function verifyBrowserDetail(page, { transactionId, clickId }) {
  need((await page.getByTestId("detail-conversionId").locator("dd").textContent())?.trim() === transactionId);
  need((await page.getByTestId("detail-clickId").locator("dd").textContent())?.trim() === clickId);
}
const bounded = async (action, ms) => {
  let timer;
  try {
    return await Promise.race([
      action,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("history_timeout")), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};
export async function completeStage({ failure, failedPhase, close, verify, publish, onFailure, progress }) {
  for (const [name, action] of close) {
    progress(name);
    try {
      await bounded(Promise.resolve().then(action), 20000);
    } catch (error) {
      failure ??= error;
      failedPhase ??= name;
    }
  }
  if (!failure) {
    try {
      verify();
      await publish();
    } catch (error) {
      failure = error;
      failedPhase = "publish";
    }
  }
  if (failure) {
    onFailure(failedPhase);
    throw new Error("history_stage_unavailable");
  }
  progress("complete");
}
function git(...args) {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
    timeout: 10000,
    env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

async function main() {
  const {
    LOCAL_STAGE_HEAD: head,
    LOCAL_STAGE_TREE: tree,
    LOCAL_STAGE_BASE_URL: base,
    LOCAL_STAGE_EVIDENCE_FILE: evidence,
    CONVERSION_HISTORY_STAGE_RUN_ID: runId,
    CONVERSION_HISTORY_STAGE_FIXTURE_FILE: fixtureFile,
    CONVERSION_HISTORY_STAGE_CREDENTIAL_FILE: credentialsFile,
  } = process.env;
  need(
    validBase(base) &&
      /^[0-9a-f]{40}$/.test(head ?? "") &&
      /^[0-9a-f]{40}$/.test(tree ?? "") &&
      uuid.test(runId ?? "") &&
      evidence &&
      fixtureFile &&
      credentialsFile &&
      !existsSync(evidence),
  );
  const source = () =>
    need(
      git("rev-parse", "HEAD") === head && git("rev-parse", "HEAD^{tree}") === tree && !git("status", "--porcelain"),
    );
  source();
  const fixtureBytes = readSafeBytes(fixtureFile);
  const fixture = validateFixture(JSON.parse(fixtureBytes));
  const {
    ADMIN_USERNAME: username,
    ADMIN_PASSWORD: password,
    POSTBACK_KEY: postbackKey,
  } = parseEnv(readSafeBytes(credentialsFile).toString("utf8"));
  need(username && password && postbackKey);
  const config = ts.parseConfigFileTextToJson(
    "wrangler.jsonc",
    readSafeBytes(resolve(root, "wrangler.jsonc")).toString("utf8"),
  );
  need(!config.error);
  const journalRoot = join(resolve(root, git("rev-parse", "--git-common-dir")), "conversion-history-stage-runs");
  const journal = openJournal(journalRoot, {
    runId,
    head,
    tree,
    fixtureSha256: digest(fixtureBytes),
    kind: "conversion-history",
  });
  const deadline = AbortSignal.timeout(220000);
  let server, browser, failure, report, bindings;
  const generatedConfig = resolve(root, ".wrangler.dev-remote.jsonc");
  const unchangedBindings = () => verifyBindingSnapshot(bindings, readSafeBytes(generatedConfig));
  let phase = "startup";
  let failedPhase;
  const progress = (value) => {
    phase = value;
    console.log(`[conversion-history-stage] ${value}`);
  };
  const request = async (path, init = {}) => {
    deadline.throwIfAborted();
    const response = await fetch(base + path, {
      ...init,
      redirect: "manual",
      signal: AbortSignal.any([deadline, AbortSignal.timeout(20000)]),
    });
    return response;
  };
  try {
    const { createServer } = await import("vite");
    server = await bounded(
      createServer({
        root,
        configFile: resolve(root, "vite.config.ts"),
        mode: "remote",
        logLevel: "silent",
        server: { host: "127.0.0.1", port: Number(new URL(base).port), strictPort: true, ws: false, watch: null },
        plugins: [
          {
            name: "conversion-history-owned-server",
            enforce: "pre",
            configureServer(instance) {
              server = instance;
            },
          },
        ],
      }),
      80000,
    );
    await bounded(server.listen(), 10000);
    bindings = bindingSnapshot(config.config, readSafeBytes(generatedConfig));
    progress("health");
    const healthResponse = await request("/api/health");
    need(healthResponse.status === 200);
    const health = await healthResponse.json();
    need(health.status === "ok" && health.environment === "prod" && /^\d+\.\d+\.\d+$/.test(health.db));
    const login = await request("/api/admin/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    need(login.status === 200);
    const { token } = await login.json();
    need(typeof token === "string" && token.length > 0);
    const api = async (path, init = {}) => {
      const response = await request(path, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } });
      need(response.status === 200);
      const result = await response.json();
      need(result.ok === true);
      return result;
    };
    const since = new Date(Date.now() - 60000).toISOString();
    const transactionId = `history-${runId}`;
    const importId = `history-import-${runId}`;
    const lookup = async (tid) => {
      const result = await api(
        `/api/admin/conversions?${new URLSearchParams({ since_iso: since, conversion_id: tid, limit: "10" })}`,
      );
      need(Array.isArray(result.rows) && result.rows.length === 1 && result.rows[0].conversionId === tid);
      return result.rows[0];
    };
    progress("click");
    let credential;
    const click = await journal.effect(
      "history-click",
      async () => {
        const response = await request(`/c/${fixture.campaignId}`, {
          headers: { "user-agent": "ConversionHistoryStage/1.0" },
        });
        need(response.status === 302);
        credential = verifyRedirect(response.headers.get("location"), fixture);
        const clickId = response.headers
          .getSetCookie()
          .map((cookie) => /^ct=([^;]+);/.exec(cookie)?.[1])
          .find((value) => uuid.test(value ?? ""));
        need(clickId);
        await response.body?.cancel();
        return { clickId, status: 302 };
      },
      { campaignId: fixture.campaignId },
    );
    progress("postbacks");
    for (const [name, status] of [
      ["initial", "lead"],
      ["transition", "sale"],
      ["replay", "sale"],
    ]) {
      await journal.effect(
        `history-postback-${name}`,
        async () => {
          const response = await request("/api/postback", {
            method: "POST",
            headers: { "content-type": "application/json", "x-postback-key": postbackKey },
            body: JSON.stringify({ clickId: credential, conversionId: transactionId, status, revenue: 0 }),
          });
          need(response.status === 200);
          const body = await response.json();
          need(
            body.ok === true &&
              body.meta?.clickId === click.clickId &&
              body.meta?.campaignId === fixture.campaignId &&
              body.meta?.conversionId === transactionId,
          );
          need(body.meta.inserted === (name === "initial"));
          need(body.meta.changes === (name === "replay" ? 0 : 1));
          return { transactionId, status, inserted: body.meta.inserted, clickId: click.clickId };
        },
        { transactionId, status },
      );
    }
    progress("history-readback");
    const conversion = await lookup(transactionId);
    need(
      conversion.clickId === click.clickId &&
        conversion.campaignId === fixture.campaignId &&
        conversion.flowId === fixture.flowId &&
        conversion.offerId === fixture.offerId,
    );
    need(
      Date.parse(conversion.clickDatetime) >= Date.parse(since) &&
        Date.parse(conversion.clickDatetime) <= Date.now() &&
        conversion.conversionType === "sale",
    );
    const history = await api(`/api/admin/conversions/${conversion.id}/history`);
    verifyHistory(history, transactionId);
    progress("import");
    await journal.effect(
      "history-import",
      async () => {
        const result = await api("/api/admin/conversions/import", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ rows: [{ conversionId: importId, clickId: `unlinked-${runId}`, status: "lead" }] }),
        });
        need(result.inserted === 1 && result.failed === 0);
        return { transactionId: importId, inserted: 1 };
      },
      { transactionId: importId },
    );
    const imported = await lookup(importId);
    const importedHistory = await api(`/api/admin/conversions/${imported.id}/history`);
    verifyImport(imported, importedHistory, runId);
    progress("browser");
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      serviceWorkers: "block",
      storageState: { cookies: [], origins: [{ origin: base, localStorage: [{ name: "admin.token", value: token }] }] },
    });
    let denied = false;
    await context.route("**/*", async (route) => {
      const req = route.request();
      if (!allowedHistoryRequest(base, req, { transactionId, conversionId: conversion.id })) {
        denied = true;
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const query = new URLSearchParams({
      range: "7d",
      filters: transactionFilters(transactionId),
    });
    await page.goto(`${base}/reports/conversions?${query}`, { timeout: 30000, waitUntil: "domcontentloaded" });
    const button = page.getByTestId("conversion-table").getByRole("button", { name: /View .* details/ });
    await button.waitFor();
    need((await button.count()) === 1);
    await button.click();
    await page.getByTestId("conversion-status-history").getByText("Postback").first().waitFor();
    await verifyBrowserDetail(page, { transactionId, clickId: click.clickId });
    need((await page.getByTestId("conversion-status-history").locator("li").count()) === 2 && !denied);
    need(
      (await page.getByTestId("detail-clickDatetime").textContent()).includes(
        new Date(conversion.clickDatetime).toISOString().slice(0, 19).replace("T", " "),
      ),
    );
    source();
    unchangedBindings();
    report = {
      base,
      environment: "remote",
      sourceTree: tree,
      remoteBindings: true,
      mocked: false,
      bindings,
      checks: [
        "unchanged-native-remote-bindings",
        "native-d1-history-transition-replay",
        "trusted-click-time",
        "import-history-missing-click-time",
        "candidate-history-browser",
      ].map((name) => ({
        name,
        status: 0,
        ...(name === "unchanged-native-remote-bindings" ? { configSha256: bindings.sha256 } : {}),
      })),
      runId,
      fixtureSha256: digest(fixtureBytes),
      conversion: {
        id: conversion.id,
        transactionId,
        clickId: click.clickId,
        clickDatetime: conversion.clickDatetime,
        history,
      },
      imported: { id: imported.id, transactionId: importId, history: importedHistory },
      schema: health.db,
      limitations: ["AE ingestion and deployed DO execution are not certified by this native local-remote stage"],
    };
  } catch (error) {
    failure = error;
    failedPhase = phase;
  }
  await completeStage({
    failure,
    failedPhase,
    close: [
      ["browser-close", () => browser?.close()],
      ["server-close", () => server?.close()],
      ["journal-close", () => journal.close()],
    ],
    progress,
    verify: () => {
      source();
      unchangedBindings();
      need(report);
    },
    publish: () => durableJson(evidence, report),
    onFailure: (phase) =>
      durableJson(join(journalRoot, runId, "failure.json"), { phase, code: "history_stage_unavailable" }),
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then(
    () => process.exit(0),
    () => {
      console.error("[conversion-history-stage] FAIL history_stage_unavailable");
      process.exit(1);
    },
  );
}
