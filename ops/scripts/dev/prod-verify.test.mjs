import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createHmac, createHash } from "node:crypto";
import { encodeUuidToOutboundSubId } from "../../../src/lib/crockford-base32.ts";

const actualClickId = "22222222-2222-4222-8222-222222222222";
const shortSubId = encodeUuidToOutboundSubId(actualClickId);

function clickToken(patch = {}) {
  const payload = JSON.stringify({
    campaignId: "14",
    flowId: "29",
    offerId: "18",
    landingId: "",
    variant: "",
    clickId: "actual-click-id",
    issuedAt: new Date().toISOString(),
    ...patch,
  });
  return `${createHmac("sha256", "test-key").update(payload).digest().subarray(0, 16).toString("base64url")}.${Buffer.from(payload).toString("base64url")}`;
}

async function verify({
  auth = false,
  fixture = false,
  strict = false,
  offerStatus = "active",
  subid = shortSubId,
  deploymentInput,
  profile = "strict-eight",
} = {}) {
  const directory = mkdtempSync(join(tmpdir(), "track-smoke-"));
  const requests = [];
  const server = createServer((req, res) => {
    requests.push(req.url);
    if (req.url === "/api/health") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(deploymentInput?.snapshot.health ?? { status: "ok", environment: "prod", db: "1.30.0" }));
    } else if (req.url === "/api/admin/auth/login") {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ token: "test-token" }));
    } else if (req.url === "/api/admin/auth/me") {
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify({ sub: "tester" }));
    } else if (req.url?.startsWith("/api/admin/conversions")) {
      res.statusCode = req.headers.authorization ? 200 : 401;
      res.setHeader("cache-control", "no-store");
      res.end(JSON.stringify({ rows: [] }));
    } else if (req.url === "/api/admin/offers/18")
      res.end(
        JSON.stringify({
          ok: true,
          row: { id: "18", status: offerStatus, archived_at: null, url: "https://offer.example/target" },
        }),
      );
    else if (req.url === "/api/admin/flows/29")
      res.end(
        JSON.stringify({
          ok: true,
          row: {
            id: "29",
            campaign_id: "14",
            offer_id: "18",
            state: "active",
            archived_at: null,
            landing_id: null,
            direct_url: null,
            action_type: null,
            landing_offer_mode: "paired",
            offer_selection: "before_click",
            schema_rows: [],
            offer_pool: [],
            landing_pool: [],
          },
        }),
      );
    else if (req.url === "/api/admin/tracking-links")
      res.end(
        JSON.stringify({
          ok: true,
          campaignId: "14",
          offerId: "18",
          campaignState: "active",
          url: `http://127.0.0.1:${server.address().port}/c/${clickToken({ clickId: "link-issuance-id" })}`,
        }),
      );
    else if (req.url?.startsWith("/c/")) {
      res.statusCode = 302;
      res.setHeader("location", `https://offer.example/target?subid=${subid}`);
      res.end();
    } else if (req.url === "/assets/app.js") res.end("console.log('test')");
    else res.end('<div id="root"></div><script src="/assets/app.js"></script>');
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    if (auth) writeFileSync(join(directory, "vars"), "ADMIN_USERNAME=tester\nADMIN_PASSWORD=test-password\n");
    if (fixture)
      writeFileSync(
        join(directory, "fixture.json"),
        JSON.stringify({
          campaignId: "14",
          flowId: "29",
          offerId: "18",
          expectedLocationOrigin: "https://offer.example",
        }),
      );
    const env = {
      ...process.env,
      RELEASE_VERIFICATION_PROFILE: profile,
      DEPLOYMENT_SMOKE_INPUT_FILE: deploymentInput ? join(directory, "smoke-input.json") : "",
      PROXY_URL: "",
      AUTH_VARS_FILE: join(directory, "vars"),
      SMOKE_CLICK_FIXTURE_FILE: fixture ? join(directory, "fixture.json") : "",
      SMOKE_REQUIRE_AUTH: strict ? "1" : "0",
      SMOKE_REQUIRE_CLICK: strict ? "1" : "0",
    };
    delete env.EXPECTED_VERSION_ID;
    delete env.EXPECTED_VERSION_TAG;
    if (deploymentInput) {
      writeFileSync(join(directory, "smoke-input.json"), JSON.stringify(deploymentInput));
      if (profile === "default") delete env.RELEASE_VERIFICATION_PROFILE;
    }
    const child = spawn(
      process.execPath,
      ["ops/scripts/dev/prod-verify.mjs", `http://127.0.0.1:${server.address().port}`],
      { env, windowsHide: true },
    );
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    const [code] = await once(child, "exit");
    return { code, output, requests };
  } finally {
    server.close();
    await once(server, "close");
    rmSync(directory, { recursive: true, force: true });
  }
}
test("public-only CLI smoke explicitly returns partial with four skipped checks", async () => {
  const r = await verify();
  assert.equal(r.code, 0);
  assert.match(r.output, /PARTIAL — passed=4 failed=0 skipped=4/);
  assert.ok(!r.requests.some((path) => path.startsWith("/c/")));
});
test("strict CLI verification fails missing authentication and click prerequisites", async () => {
  const r = await verify({ strict: true });
  assert.equal(r.code, 1);
  assert.match(r.output, /FAIL — passed=4 failed=4 skipped=0/);
});
test("authenticated CLI smoke cannot pass without an explicit fixture", async () => {
  const r = await verify({ auth: true });
  assert.equal(r.code, 1);
  assert.match(r.output, /Smoke fixture required/);
  assert.match(r.output, /passed=7 failed=1/);
});
test("full CLI smoke validates the configured fixture and emits only one click", async () => {
  const r = await verify({ auth: true, fixture: true, strict: true });
  assert.equal(r.code, 0);
  assert.match(r.output, /PASS — passed=8 failed=0 skipped=0/);
  assert.equal(r.requests.filter((path) => path.startsWith("/c/")).length, 1);
  assert.doesNotMatch(r.output, /fake-token|test-token|test-password/);
});

test("CLI refuses a paused fixture Offer before any click", async () => {
  const r = await verify({ auth: true, fixture: true, strict: true, offerStatus: "inactive" });
  assert.equal(r.code, 1);
  assert.match(r.output, /FAIL — passed=7 failed=1 skipped=0/);
  assert.equal(r.requests.filter((path) => path.startsWith("/c/")).length, 0);
});

test("CLI fails a same-origin redirect with a malformed click reference", async () => {
  const r = await verify({ auth: true, fixture: true, strict: true, subid: "short" });
  assert.equal(r.code, 1);
  assert.match(r.output, /FAIL — passed=7 failed=1 skipped=0/);
  assert.equal(r.requests.filter((path) => path.startsWith("/c/")).length, 1);
  assert.doesNotMatch(r.output, /link-issuance-id|actual-click-id|test-token|test-password/);
});

function deploymentFixture() {
  // Offline response-shaped evidence. It is never a production acceptance receipt.
  const uuid = (n) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`,
    sha = "a".repeat(40),
    protocol = { reader: 2, publisher: 1 };
  const configText = JSON.stringify({
    name: "keitaro-benchmark-cf",
    compatibility_date: "2026-11-01",
    compatibility_flags: [],
    migrations: [{ tag: "v3-click-context" }],
  });
  const expected = {
    accountId: "a".repeat(32),
    workerName: "keitaro-benchmark-cf",
    deploymentId: uuid(1),
    versionId: uuid(2),
    versionTag: `gh-${sha}`,
    versionMessage: `commit=${sha} source=local pr=https://github.com/isuyee88/keitaro-benchmark-cf/pull/337 release=${uuid(3)}`,
    migrationTag: "v3-click-context",
  };
  const version = {
    id: expected.versionId,
    annotations: { "workers/tag": expected.versionTag, "workers/message": expected.versionMessage },
    resources: {
      script: { etag: "offline-response" },
      script_runtime: {
        migration_tag: expected.migrationTag,
        compatibility_date: "2026-11-01",
        compatibility_flags: [],
      },
      bindings: [{ name: "ENVIRONMENT", type: "plain_text", text: "prod" }],
    },
  };
  return {
    expected,
    protocol,
    configText,
    previousVersionId: uuid(4),
    source: {
      sha,
      tree: "b".repeat(40),
      stageHead: "c".repeat(40),
      stageScriptSha256: "d".repeat(64),
      artifactSha256: "e".repeat(64),
      configSha256: createHash("sha256").update(configText).digest("hex"),
    },
    snapshot: {
      remote: expected,
      deployment: { id: expected.deploymentId, versions: [{ version_id: expected.versionId, percentage: 100 }] },
      version,
      baselineVersion: { ...version, id: uuid(4) },
      health: {
        status: "ok",
        environment: "prod",
        db: "1.30.0",
        cloudflareVersion: { id: expected.versionId, tag: expected.versionTag },
        landingDeliveryProtocol: protocol,
      },
    },
  };
}

test("default deployment CLI uses only health GET even when business auth and click fixtures exist", async () => {
  const r = await verify({ profile: "default", auth: true, fixture: true, deploymentInput: deploymentFixture() });
  assert.equal(r.code, 0);
  assert.match(r.output, /PASS — passed=4 failed=0 skipped=0/);
  assert.match(r.output, /"profile":"deployment-smoke"/);
  assert.deepEqual(r.requests, ["/api/health"]);
  assert.doesNotMatch(r.output, /test-password|test-token/);
});

test("deployment CLI fails closed before business calls if release evidence or actual version is wrong", async () => {
  const missing = await verify({ profile: "deployment-smoke", auth: true, fixture: true });
  assert.equal(missing.code, 2);
  assert.deepEqual(missing.requests, []);
  const input = deploymentFixture();
  input.snapshot.health.cloudflareVersion = {
    id: "00000009-1111-4111-8111-111111111111",
    tag: input.expected.versionTag,
  };
  const wrong = await verify({ profile: "default", deploymentInput: input, auth: true, fixture: true });
  assert.equal(wrong.code, 2);
  assert.deepEqual(wrong.requests, ["/api/health"]);
});
