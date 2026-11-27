import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { fixtureIdentity, fixtureInputs, LOCAL_CREDENTIALS } from "./local-fixture.mjs";
import { LOCAL_CAPABILITIES } from "./fixture-stage-evidence.mjs";

export async function runLocalFixtureJourney({ base, head, tree, fixture, scope, exercise = false }) {
  const origin = new URL(base);
  assert.ok(
    origin.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname) &&
      origin.origin === base,
    "loopback origin required",
  );
  let token;
  const request = async (path, method = "GET", body) => {
    assert.ok(path.startsWith("/") && !path.startsWith("//"));
    const r = await fetch(base + path, {
      method,
      redirect: "error",
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    assert.ok(r.ok, `${method} ${path.split("?")[0]} HTTP ${r.status}`);
    const b = await r.json();
    assert.notEqual(b.ok, false);
    return b;
  };
  const identity = await request("/__fixture/identity");
  assert.equal(identity.environment, "local-fixture");
  assert.equal(identity.remoteBindings, false);
  assert.equal(identity.outbound, "blocked");
  assert.equal((await request("/__fixture/outbound-check")).outboundBlocked, true);
  assert.deepEqual(fixtureIdentity(identity), fixture);
  assert.equal(identity.db, fixture.schemaVersion);
  if (!exercise) {
    assert.equal(identity.clean, true, "restart local server after freezing the clean source");
    assert.equal(identity.head, head);
    assert.equal(identity.sourceTree, tree);
  }
  const login = await request("/api/admin/auth/login", "POST", {
    username: LOCAL_CREDENTIALS.ADMIN_USERNAME,
    password: LOCAL_CREDENTIALS.ADMIN_PASSWORD,
  });
  assert.equal(typeof login.token, "string");
  token = login.token;
  const row = async (type, id) => (await request(`/api/admin/${type}/${id}`)).row;
  const create = async (type, body) => (await request(`/api/admin/${type}`, "POST", body)).row;
  const suffix = randomUUID().slice(0, 8);
  const source = await create("sources", { name: `Fixture source ${suffix}`, type: "manual" });
  const offer = await create("offers", {
    name: `Fixture offer ${suffix}`,
    url: base + "/__fixture/offer",
    network_id: "9101",
  });
  const campaign = await create("campaigns", {
    name: `Fixture campaign ${suffix}`,
    default_offer_id: String(offer.id),
    default_source_id: String(source.id),
    state: "active",
  });
  const flow = await create("flows", {
    name: `Fixture flow ${suffix}`,
    campaign_id: String(campaign.id),
    offer_id: String(offer.id),
    state: "active",
  });
  const savedName = `Fixture saved ${suffix}`;
  await request(`/api/admin/offers/${offer.id}`, "PUT", {
    name: savedName,
    url: base + "/__fixture/offer",
    network_id: "9101",
  });
  assert.equal((await row("offers", offer.id)).name, savedName);
  assert.equal((await row("campaigns", campaign.id)).default_source_id, String(source.id));
  assert.equal((await row("campaigns", campaign.id)).default_offer_id, String(offer.id));
  assert.equal((await row("flows", flow.id)).offer_id, String(offer.id));
  const attachment = await request(`/api/admin/flows/${flow.id}/attach`, "POST", { campaign_ids: ["9102"] });
  assert.ok(attachment.attached >= 1);
  const links = await request(`/api/admin/flows/${flow.id}/attach`);
  assert.deepEqual(links.campaigns.map(String).sort(), ["9102", String(campaign.id)].sort());
  assert.deepEqual((await request("/api/admin/flows/9101/attach")).campaigns.map(String).sort(), ["9101", "9102"]);
  assert.equal((await row("flows", 9102)).campaign_id, null);
  assert.equal((await row("flows", 9103)).state, "inactive");
  assert.equal((await row("flows", 9104)).legacy_id, "fixture-legacy-flow");
  const native = await request("/__fixture/d1-contract", "POST");
  assert.equal(native.batchRollback, true);
  assert.equal(native.sessionReadAfterWrite, true);
  assert.equal(native.cloudSessionConsistencyTested, false);

  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ locale: "en-US" });
    await context.route("**/*", (route) => {
      const u = new URL(route.request().url());
      return u.origin === base ? route.continue() : route.abort("blockedbyclient");
    });
    await context.addInitScript(() => {
      localStorage.setItem("i18nextLng", "en");
    });
    const page = await context.newPage();
    page.setDefaultTimeout(20_000);
    await page.goto(base + `/login?next=/offers/${offer.id}`);
    await page.locator('input[autocomplete="username"]').fill(LOCAL_CREDENTIALS.ADMIN_USERNAME);
    await page.locator('input[autocomplete="current-password"]').fill(LOCAL_CREDENTIALS.ADMIN_PASSWORD);
    await page.locator('button[type="submit"]').click();
    await page.waitForURL(base + `/offers/${offer.id}`);
    const input = page.getByRole("textbox", { name: "Offer name", exact: true });
    await input.fill(savedName + " browser");
    const response = page.waitForResponse(
      (r) => r.url() === base + `/api/admin/offers/${offer.id}` && r.request().method() === "PUT",
    );
    await page.getByRole("button", { name: "Save", exact: true }).click();
    assert.equal((await response).status(), 200);
    await page.goto(base + `/offers/${offer.id}`);
    await input.waitFor();
    assert.equal(await input.inputValue(), savedName + " browser");
    assert.equal((await row("offers", offer.id)).name, savedName + " browser");
  } finally {
    await browser.close();
  }
  // Only locally created objects are archived/deleted through the real API; no remote cleanup exists.
  await request(`/api/admin/flows/${flow.id}/attach/9102`, "DELETE");
  assert.deepEqual((await request(`/api/admin/flows/${flow.id}/attach`)).campaigns.map(String), [String(campaign.id)]);
  const beforeDelete = await create("sources", { name: `Fixture disposable ${suffix}`, type: "manual" });
  const removed = await request(`/api/admin/sources/${beforeDelete.id}`, "DELETE");
  assert.equal(removed.archived, true);
  return {
    base,
    environment: "local-fixture",
    sourceTree: tree,
    remoteBindings: false,
    mocked: false,
    fixture,
    scope,
    coverage: LOCAL_CAPABILITIES,
    checks: LOCAL_CAPABILITIES.map((name) => ({ name, status: 0 })),
    objects: { source: source.id, offer: offer.id, campaign: campaign.id, flow: flow.id },
    localRuntime: "vite/workerd",
    cloudSessionConsistencyTested: false,
    certifiable: !exercise,
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const exercise = process.argv.slice(2).join(" ") === "--exercise";
  const base = process.env.LOCAL_STAGE_BASE_URL ?? (exercise ? "http://127.0.0.1:8811" : undefined);
  const file = process.env.LOCAL_STAGE_EVIDENCE_FILE ?? (exercise ? ".gstack/local-fixture-exercise.json" : undefined);
  try {
    assert.ok(base && file, "stage context required");
    const report = await runLocalFixtureJourney({
      base,
      head: process.env.LOCAL_STAGE_HEAD,
      tree: process.env.LOCAL_STAGE_TREE,
      fixture: process.env.LOCAL_STAGE_FIXTURE
        ? JSON.parse(process.env.LOCAL_STAGE_FIXTURE)
        : fixtureIdentity(fixtureInputs(process.cwd())),
      scope: process.env.LOCAL_STAGE_SCOPE ? JSON.parse(process.env.LOCAL_STAGE_SCOPE) : { name: "exercise-only" },
      exercise,
    });
    mkdirSync(dirname(resolve(file)), { recursive: true });
    writeFileSync(file, JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify({ status: 0, checks: report.checks, certifiable: report.certifiable }));
  } catch (e) {
    console.error(
      `Local fixture journey failed: ${e instanceof assert.AssertionError ? e.message : "application/browser unavailable"}`,
    );
    process.exitCode = 1;
  }
}
