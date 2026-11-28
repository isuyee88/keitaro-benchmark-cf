import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseEnv } from "node:util";
import { importUaRules } from "../../../shared/bot-ua.ts";
import { durableJson, readSafeBytes } from "./local-upload-confirmation-evidence.mjs";
import { previewHealthMatches } from "./remote-preview-stage.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const sha = /^[0-9a-f]{40}$/;
const entityId = /^[1-9]\d{0,14}$/;
const revisionPattern = /^"[0-9a-f]{64}"$/;
const browserUa = "Mozilla/5.0 AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

class StageError extends Error {}
function requireCheck(condition, phase) {
  if (!condition) throw new StageError(phase);
}

function validateFixture(fixture) {
  requireCheck(
    fixture &&
      [fixture.campaignId, fixture.botFlowId, fixture.controlFlowId].every(
        (id) => typeof id === "string" && entityId.test(id),
      ) &&
      fixture.botFlowId !== fixture.controlFlowId,
    "fixture-invalid",
  );
}

export async function runBotUaJourney({ fixture, runId }, io) {
  validateFixture(fixture);
  requireCheck(uuid.test(runId ?? ""), "run-id-invalid");
  const id = `bot-ua-stage:${runId}`;
  const ua = `${browserUa} Stage/${runId}`;
  const since = new Date(Date.now() - 30_000).toISOString();
  const checks = [];
  const record = (name, details = {}) => checks.push({ name, status: 0, ...details });
  const fixtureRule = {
    id,
    pattern: `${ua} Preview`,
    match: "prefix",
    enabled: false,
    category: "stage",
    source: "bot-ua-stage",
    comment: `Bot UA stage ${runId}`,
  };
  const activeRule = { ...fixtureRule, pattern: ua, match: "exact", enabled: true };
  const disabledRule = { ...activeRule, enabled: false };

  const read = async (cleanup = false) => {
    const snapshot = await io.readSettings();
    requireCheck(revisionPattern.test(snapshot?.revision ?? ""), "conditional-settings-unavailable");
    requireCheck(
      (cleanup || snapshot.bots?.enableUserAgentList === true) &&
        snapshot.bots &&
        typeof snapshot.bots.extraSignatures === "string" &&
        Array.isArray(snapshot.bots.uaRules),
      "bot-settings-unavailable",
    );
    return snapshot;
  };
  const findRule = (bots) => bots.uaRules.find((rule) => rule.id === id);
  async function change(expectedRules, replacement, cleanup = false) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { bots, revision } = await read(cleanup);
      const owned = findRule(bots);
      if (isDeepStrictEqual(owned, replacement)) return;
      requireCheck(
        expectedRules.some((rule) => isDeepStrictEqual(owned, rule)),
        "test-rule-changed",
      );
      const uaRules = owned
        ? bots.uaRules.map((rule) => (rule.id === id ? replacement : rule))
        : [...bots.uaRules, replacement];
      if (await io.saveSettings({ bots: { ...bots, uaRules }, revision })) return;
    }
    throw new StageError("settings-conflict");
  }

  const click = async (agent, expectedBot) => {
    const { clickId } = await io.click({ campaignId: fixture.campaignId, ua: agent });
    requireCheck(uuid.test(clickId ?? ""), "click-id-invalid");
    return { clickId, expectedBot, flowId: expectedBot ? fixture.botFlowId : fixture.controlFlowId };
  };
  const initial = await read();
  requireCheck(findRule(initial.bots) === undefined, "test-rule-exists");
  await change([undefined], fixtureRule);
  const reopened = await read();
  requireCheck(isDeepStrictEqual(findRule(reopened.bots), fixtureRule), "saved-rule-mismatch");
  const imported = importUaRules(reopened.bots.uaRules, [activeRule], reopened.bots.extraSignatures);
  requireCheck(isDeepStrictEqual(imported.rules, reopened.bots.uaRules), "import-did-not-preserve-edit");
  record("saved-disabled-rule-and-repeat-import");

  const expected = [];
  let journeyError;
  try {
    expected.push(await click(ua, false));
    // The request might commit before its response is seen. Cleanup checks that case too.
    await change([fixtureRule], activeRule);
    requireCheck(isDeepStrictEqual(findRule((await read()).bots), activeRule), "saved-rule-mismatch");
    record("edited-and-reopened-literal-rule");
    expected.push(await click(ua, true), await click(`${ua} Extra`, false));
  } catch (error) {
    journeyError = error;
  }

  try {
    // Advance the initial disabled value too, invalidating any enable still using its revision.
    await change([fixtureRule, activeRule], disabledRule, true);
    requireCheck(isDeepStrictEqual(findRule((await read(true)).bots), disabledRule), "test-rule-cleanup-mismatch");
  } catch (error) {
    if (!journeyError) throw error;
    throw new StageError(
      `${journeyError instanceof StageError ? journeyError.message : "journey-request-failed"}+cleanup-failed`,
    );
  }
  if (journeyError) throw journeyError;
  record("test-rule-disabled");
  expected.push(await click(ua, false));
  requireCheck(new Set(expected.map(({ clickId }) => clickId)).size === expected.length, "duplicate-click-id");
  record("four-click-redirects");

  const observed = new Map();
  for (let attempt = 0; attempt < 16 && observed.size < expected.length; attempt++) {
    if (attempt) await io.wait(4000);
    const rows = await io.readClicks({ since, campaignId: fixture.campaignId });
    for (const row of rows) {
      if (expected.some(({ clickId }) => clickId === row.clickId)) observed.set(row.clickId, row);
    }
  }
  requireCheck(observed.size === expected.length, "click-logs-pending");
  for (const target of expected) {
    const row = observed.get(target.clickId);
    requireCheck(
      row.campaignId === fixture.campaignId &&
        row.flowId === target.flowId &&
        row.isBot === target.expectedBot &&
        (Array.isArray(row.requestContext?.bot_reason) && row.requestContext.bot_reason.includes("list:ua")) ===
          target.expectedBot,
      "click-evidence-mismatch",
    );
  }
  record("analytics-engine-bot-and-flow-readback", {
    campaignId: fixture.campaignId,
    observations: expected.map(({ clickId }) => {
      const row = observed.get(clickId);
      return {
        clickId,
        flowId: row.flowId,
        isBot: row.isBot,
        listUa: row.requestContext?.bot_reason?.includes("list:ua") ?? false,
      };
    }),
  });
  return checks;
}

export function createBotUaTransport({ base, token, fetcher = fetch }) {
  const transport = (path, init) =>
    fetcher(`${base}${path}`, { redirect: "manual", signal: AbortSignal.timeout(20_000), ...init });
  const authenticated = (path, init = {}) =>
    transport(path, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } });
  return {
    async readSettings() {
      const response = await authenticated("/api/admin/settings");
      requireCheck(response.status === 200, "settings-read-failed");
      const body = await response.json();
      return { bots: body.settings?.bots, revision: body.botSettingsRevision };
    },
    async saveSettings({ bots, revision }) {
      requireCheck(revisionPattern.test(revision ?? ""), "conditional-settings-unavailable");
      const response = await authenticated("/api/admin/settings/bots", {
        method: "PUT",
        headers: { "content-type": "application/json", "if-match": revision },
        body: JSON.stringify(bots),
      });
      if (response.status === 409 || response.status === 412) return false;
      requireCheck(response.status === 200 && (await response.json())?.ok === true, "settings-save-failed");
      return true;
    },
    async click({ campaignId, ua }) {
      requireCheck(entityId.test(campaignId), "fixture-invalid");
      const response = await transport(`/c/${campaignId}`, {
        headers: { "user-agent": ua, "accept-language": "en-US,en;q=0.9" },
      });
      requireCheck(response.status === 302 && Boolean(response.headers.get("location")), "click-did-not-redirect");
      const clickId = response.headers
        .getSetCookie()
        .map((cookie) => /^ct=([^;]+);/.exec(cookie)?.[1])
        .find((id) => id && uuid.test(id));
      await response.body?.cancel();
      return { clickId };
    },
    async readClicks({ since, campaignId }) {
      const query = new URLSearchParams({ since_iso: since, campaign_id: campaignId, limit: "200" });
      const response = await authenticated(`/api/admin/clicks?${query}`);
      requireCheck(response.status === 200, "click-logs-read-failed");
      const body = await response.json();
      requireCheck(body.ok === true && Array.isArray(body.rows), "click-logs-invalid");
      return body.rows;
    },
    wait: delay,
  };
}

async function main(env, diagnostic) {
  const {
    LOCAL_STAGE_BASE_URL: base,
    LOCAL_STAGE_HEAD: head,
    LOCAL_STAGE_TREE: tree,
    LOCAL_STAGE_EVIDENCE_FILE: evidenceFile,
    LOCAL_STAGE_REMOTE_PREVIEW: previewInput,
    BOT_UA_STAGE_FIXTURE_FILE: fixtureFile,
    BOT_UA_STAGE_DIAGNOSTIC_FILE: diagnosticFile,
    BOT_UA_STAGE_CREDENTIAL_FILE: credentialsFile,
  } = env;
  const port = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(base ?? "")?.[1];
  requireCheck(port && Number(port) <= 65535 && fixtureFile && credentialsFile, "stage-inputs-invalid");
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      timeout: 10_000,
      stdio: ["ignore", "pipe", "pipe"],
      env: Object.fromEntries(Object.entries(env).filter(([key]) => !/^GIT_/i.test(key))),
    }).trim();
  const verifySource = () =>
    requireCheck(
      sha.test(head ?? "") &&
        sha.test(tree ?? "") &&
        git("rev-parse", "HEAD") === head &&
        git("rev-parse", "HEAD^{tree}") === tree &&
        git("status", "--porcelain") === "",
      "stage-source-invalid",
    );
  let preview;
  if (!diagnostic) {
    verifySource();
    requireCheck(evidenceFile && !existsSync(evidenceFile), "stage-output-invalid");
    preview = previewInput ? JSON.parse(previewInput) : null;
    requireCheck(
      /^[0-9a-f]{64}$/.test(preview?.configurationSha256 ?? "") && /^\d+\.\d+\.\d+$/.test(preview?.schema ?? ""),
      "managed-preview-required",
    );
  }
  if (diagnostic && diagnosticFile) requireCheck(!existsSync(diagnosticFile), "stage-output-invalid");
  const fixture = JSON.parse(readSafeBytes(fixtureFile).toString("utf8"));
  validateFixture(fixture);
  const { ADMIN_USERNAME: username, ADMIN_PASSWORD: password } = parseEnv(
    readSafeBytes(credentialsFile).toString("utf8"),
  );
  requireCheck(username && password, "stage-credentials-missing");
  const request = (path, init = {}) =>
    fetch(`${base}${path}`, { ...init, redirect: "error", signal: AbortSignal.timeout(30_000) });
  const healthResponse = await request("/api/health");
  const health = await healthResponse.json();
  requireCheck(
    healthResponse.status === 200 && previewHealthMatches(health, preview?.schema ?? health.db),
    "remote-preview-d1-unavailable",
  );
  const auth = await request("/api/admin/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const login = await auth.json();
  requireCheck(auth.status === 200 && typeof login.token === "string" && login.token, "stage-login-failed");
  const runId = randomUUID();
  console.log(`[bot-ua-stage] schema ${health.db}, run ${runId}`);
  const checks = await runBotUaJourney({ fixture, runId }, createBotUaTransport({ base, token: login.token }));
  if (!diagnostic) {
    verifySource();
    durableJson(evidenceFile, {
      base,
      environment: "remote",
      sourceTree: tree,
      remoteBindings: true,
      mocked: false,
      checks: [
        {
          name: "candidate-remote-preview",
          status: 0,
          schema: preview.schema,
          configurationSha256: preview.configurationSha256,
        },
        ...checks,
      ],
    });
  }
  if (diagnostic && diagnosticFile) {
    durableJson(diagnosticFile, { mode: "diagnostic", base, runId, schema: health.db, checks });
  }
  console.log(`[bot-ua-stage] ${diagnostic ? "diagnostic" : "stage"} completed ${checks.length} API checks`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const args = process.argv.slice(2);
  try {
    requireCheck(args.length === 0 || (args.length === 1 && args[0] === "--diagnostic"), "stage-arguments-invalid");
    await main(process.env, args.length === 1);
  } catch (error) {
    console.error(`[bot-ua-stage] FAIL ${error instanceof StageError ? error.message : "stage-unavailable"}`);
    process.exitCode = 1;
  }
}
