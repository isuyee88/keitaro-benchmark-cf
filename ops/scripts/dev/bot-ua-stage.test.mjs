import assert from "node:assert/strict";
import { test } from "node:test";
import { runBotUaJourney } from "./bot-ua-stage.mjs";

const runId = "1ea8a5e0-7f3d-4d28-8bb9-54a20a850272";
const fixture = { campaignId: "123", botFlowId: "23", controlFlowId: "24" };

const testRevision = (version) => `"${String(version).padStart(64, "0")}"`;

function setup({ revision = true, conflict = false, omitReason = false } = {}) {
  const original = { id: "manual", pattern: "Original/1", match: "exact", enabled: false, comment: "keep" };
  let bots = { enableUserAgentList: true, extraSignatures: "Legacy", uaRules: [original] };
  let version = 1;
  const saves = [];
  const rows = [];
  const readSettings = () => ({ bots: structuredClone(bots), revision: revision ? testRevision(version) : null });
  const saveSettings = ({ bots: next, revision: expected }) => {
    if (conflict && saves.length === 1 && version === 2) {
      bots = { ...bots, extraSignatures: "Concurrent" };
      version++;
    }
    assert.equal(typeof expected, "string");
    if (expected !== testRevision(version)) return false;
    bots = structuredClone(next);
    version++;
    saves.push(bots);
    return true;
  };
  const click = ({ campaignId, ua }) => {
    assert.equal(campaignId, fixture.campaignId);
    const isBot = bots.uaRules.some((rule) => rule.enabled && rule.match === "exact" && rule.pattern === ua);
    const clickId = `b3f53511-7bc1-41cd-ba20-35e2c5a62eb${rows.length}`;
    rows.push({
      campaignId,
      clickId,
      flowId: isBot ? fixture.botFlowId : fixture.controlFlowId,
      isBot,
      requestContext: { bot_reason: isBot && !omitReason ? ["list:ua"] : [] },
    });
    return { clickId };
  };
  const io = { readSettings, saveSettings, click, readClicks: () => rows, wait: async () => {} };
  return { saves, rows, original, io, result: () => readSettings().bots };
}

test("validates exact-match Bot routing and AE before disabling the scoped test rule", async () => {
  const scenario = setup({ conflict: true });
  const result = await runBotUaJourney({ fixture, runId }, scenario.io);
  assert.equal(result.length, 5);
  assert.deepEqual(
    scenario.rows.map((row) => row.isBot),
    [false, true, false, false],
  );
  assert.equal(scenario.saves.length, 3);
  assert.deepEqual(scenario.result().uaRules[0], scenario.original);
  assert.equal(scenario.result().extraSignatures, "Concurrent");
  const scoped = scenario.result().uaRules.slice(1);
  assert.equal(scoped.length, 1);
  assert.equal(scoped[0].enabled, false);
  assert.equal(scoped[0].comment, `Bot UA stage ${runId}`);
});

test("refuses shared writes when Settings does not provide a conditional revision", async () => {
  const scenario = setup({ revision: false });
  await assert.rejects(runBotUaJourney({ fixture, runId }, scenario.io), {
    message: "conditional-settings-unavailable",
  });
  assert.deepEqual(scenario.saves, []);
  assert.deepEqual(scenario.rows, []);
});

test("missing AE evidence fails the run while still disabling only the test rule", async () => {
  const scenario = setup({ omitReason: true });
  await assert.rejects(runBotUaJourney({ fixture, runId }, scenario.io), { message: "click-evidence-mismatch" });
  assert.deepEqual(scenario.result().uaRules[0], scenario.original);
  assert.equal(scenario.result().uaRules[1].enabled, false);
});

test("disabling the fixture invalidates an enable that commits after its client times out", async () => {
  const scenario = setup();
  const { saveSettings } = scenario.io;
  const timeout = new Error("enable timed out");
  let delayedEnable;
  scenario.io.saveSettings = (snapshot) => {
    if (snapshot.bots.uaRules[1].enabled) {
      delayedEnable = () => saveSettings(snapshot);
      throw timeout;
    }
    return saveSettings(snapshot);
  };

  await assert.rejects(runBotUaJourney({ fixture, runId }, scenario.io), timeout);
  assert.equal(typeof delayedEnable, "function");
  assert.equal(delayedEnable(), false);
  assert.deepEqual(scenario.result().uaRules[0], scenario.original);
  assert.equal(scenario.result().uaRules[1].match, "exact");
  assert.equal(scenario.result().uaRules[1].enabled, false);
});

test("cleanup disables its rule while preserving a concurrent global UA switch change", async () => {
  const scenario = setup();
  const { saveSettings } = scenario.io;
  scenario.io.saveSettings = (snapshot) => {
    const result = saveSettings(snapshot);
    if (result && snapshot.bots.uaRules[1].enabled) {
      const current = scenario.io.readSettings();
      saveSettings({ ...current, bots: { ...current.bots, enableUserAgentList: false } });
    }
    return result;
  };
  await assert.rejects(runBotUaJourney({ fixture, runId }, scenario.io), { message: "bot-settings-unavailable" });
  assert.equal(scenario.result().enableUserAgentList, false);
  assert.equal(scenario.result().uaRules[1].enabled, false);
  assert.deepEqual(scenario.result().uaRules[0], scenario.original);
});

function successfulResponse(payload, headers = {}) {
  return new Response(JSON.stringify(payload), { status: 200, headers });
}

test("sends conditional settings writes and refuses to follow the click redirect", async () => {
  const calls = [];
  const { createBotUaTransport } = await import("./bot-ua-stage.mjs");
  const base = "http://127.0.0.1:8814";
  const clickId = "c95bc8c4-6dcc-4af1-b771-61e4ff44ac22";
  const transport = createBotUaTransport({
    base,
    token: "test-token",
    fetcher: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith("/settings")) {
        return successfulResponse({ settings: { bots: { uaRules: [] } }, botSettingsRevision: testRevision(42) });
      }
      if (url.endsWith("/settings/bots")) return new Response(null, { status: 412 });
      return new Response(null, {
        status: 302,
        headers: { location: "https://offer.invalid/", "set-cookie": `ct=${clickId}; Path=/; HttpOnly` },
      });
    },
  });
  const snapshot = await transport.readSettings();
  assert.equal(await transport.saveSettings(snapshot), false);
  assert.equal(calls[1].init.headers["if-match"], testRevision(42));
  assert.deepEqual(await transport.click({ campaignId: fixture.campaignId, ua: "Test stage UA" }), { clickId });
  assert.equal(calls[2].url, `${base}/c/${fixture.campaignId}`);
  assert.equal(calls[2].init.redirect, "manual");
  assert.equal(calls[2].init.headers.authorization, undefined);
});
