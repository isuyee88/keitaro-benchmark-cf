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
  let server, browser, failure, report;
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
    verifyBindings(config.config, JSON.parse(readSafeBytes(resolve(root, ".wrangler.dev-remote.jsonc"))));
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
        const target = new URL(response.headers.get("location"));
        need(target.origin === fixture.expectedLocationOrigin);
        credential = target.searchParams.get(fixture.tokenParam);
        need(typeof credential === "string" && /^[0-9A-HJKMNP-TV-Z]{26}$/.test(credential));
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
    need(imported.clickDatetime === null);
    const importedHistory = await api(`/api/admin/conversions/${imported.id}/history`);
    need(
      importedHistory.conversionId === importId &&
        importedHistory.rows.length === 1 &&
        importedHistory.rows[0].source === "import" &&
        importedHistory.rows[0].fromStatus === null &&
        importedHistory.rows[0].toConversionType === "lead" &&
        importedHistory.nextBeforeId === null &&
        Number.isFinite(Date.parse(importedHistory.rows[0].observedAt)),
    );
    progress("browser");
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      storageState: { cookies: [], origins: [{ origin: base, localStorage: [{ name: "admin.token", value: token }] }] },
    });
    let denied = false;
    await context.route("**/*", async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const historyRead =
        req.method() === "GET" &&
        url.origin === base &&
        url.pathname === `/api/admin/conversions/${conversion.id}/history` &&
        [...url.searchParams.keys()].every((key) => ["limit", "before_id"].includes(key));
      const flag =
        req.method() === "GET" &&
        req.resourceType() === "image" &&
        url.origin === base &&
        /^\/icons\/flags\/[a-z]{2}\.svg$/.test(url.pathname) &&
        !url.search;
      if (!historyRead && !flag && !allowedBrowserRequest(base, req)) {
        denied = true;
        return route.abort();
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    const query = new URLSearchParams({
      range: "7d",
      filters: JSON.stringify([{ field: "conversionId", operator: "EQUALS", values: [transactionId] }]),
    });
    await page.goto(`${base}/reports/conversions?${query}`, { timeout: 30000, waitUntil: "domcontentloaded" });
    const button = page.getByTestId("conversion-table").getByRole("button", { name: /View .* details/ });
    await button.waitFor();
    need((await button.count()) === 1);
    await button.click();
    await page.getByTestId("conversion-status-history").getByText("Postback").first().waitFor();
    need((await page.getByTestId("conversion-status-history").locator("li").count()) === 2 && !denied);
    need(
      (await page.getByTestId("detail-clickDatetime").textContent()).includes(
        new Date(conversion.clickDatetime).toISOString().slice(0, 19).replace("T", " "),
      ),
    );
    source();
    report = {
      base,
      environment: "remote",
      sourceTree: tree,
      remoteBindings: true,
      mocked: false,
      checks: [
        "native-d1-history-transition-replay",
        "trusted-click-time",
        "import-history-missing-click-time",
        "candidate-history-browser",
      ].map((name) => ({ name, status: 0 })),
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
  for (const [name, action] of [
    ["browser-close", () => browser?.close()],
    ["server-close", () => server?.close()],
    ["journal-close", () => journal.close()],
  ]) {
    progress(name);
    try {
      await bounded(Promise.resolve().then(action), 20000);
    } catch (error) {
      failure ??= error;
      failedPhase ??= name;
    }
  }
  if (failure) {
    durableJson(join(journalRoot, runId, "failure.json"), { phase: failedPhase, code: "history_stage_unavailable" });
    throw new Error("history_stage_unavailable");
  }
  source();
  need(report);
  durableJson(evidence, report);
  progress("complete");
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
