import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { allowedBrowserRequest, readManifest, validBase } from "./logs-stage.mjs";

const base = "http://127.0.0.1:8818";
const request = (path, method = "GET", type = "fetch") => ({
  url: () => new URL(path, base).href,
  method: () => method,
  resourceType: () => type,
});

test("only loopback HTTP with an explicit valid port is accepted", () => {
  assert.equal(validBase(base), true);
  for (const bad of [
    "http://localhost:8818",
    `${base}/`,
    `${base}?x=1`,
    "http://127.0.0.1:65536",
    "https://127.0.0.1:8818",
    "http://127.0.0.1:8818@outside.example",
  ]) {
    assert.equal(validBase(bad), false);
  }
});

test("only scoped browser reads are forwarded", () => {
  for (const allowed of [
    request("/api/admin/clicks?limit=25"),
    request("/reports/conversions", "GET", "document"),
    request("/web/src/main.tsx?t=1", "GET", "script"),
    request("/src/lib/conversion-context-view.ts", "GET", "script"),
    request("/node_modules/mantine-datatable/dist/styles.layer.css", "GET", "script"),
  ]) {
    assert.equal(allowedBrowserRequest(base, allowed), true);
  }
  for (const blocked of [
    request("/api/admin/exports", "POST"),
    request("/api/admin/clicks", "DELETE"),
    request("/api/admin/archive"),
    request("/api/admin/%63licks"),
    request("/api/admin/clicks?unknown=1"),
    request("/src/lib/conversion-context-view.ts", "POST", "script"),
    request("/src/lib/conversions.ts", "GET", "script"),
    request("/c/signed-click", "GET", "image"),
    request("https://outside.example/api/admin/clicks"),
    request("/reports/conversions", "POST", "document"),
  ])
    assert.equal(allowedBrowserRequest(base, blocked), false);
});

test("manifest requires fixed windows and distinct typed samples covering two pages", () => {
  const window = { since: "2026-01-01T00:00:00Z", until: "2026-01-02T00:00:00Z" };
  const clicks = Array.from({ length: 26 }, (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`);
  const manifest = {
    version: 1,
    observedAt: window.until,
    clicks: { ...window, expectedIds: clicks },
    conversions: { ...window, expectedIds: [1, 2, 3] },
  };
  assert.equal(readManifest(manifest).clicks.since, "2026-01-01T00:00:00.000Z");
  assert.throws(() => readManifest({ ...manifest, clicks: { ...manifest.clicks, expectedIds: clicks.slice(1) } }));
  assert.throws(() => readManifest({ ...manifest, conversions: { ...manifest.conversions, expectedIds: [1, 1, 2] } }));
  assert.throws(() => readManifest({ ...manifest, clicks: { ...manifest.clicks, since: window.until } }));
});

test("invalid inputs report only fixed phase labels", () => {
  const sensitive = "credential-text-must-not-appear";
  const run = spawnSync(process.execPath, ["ops/scripts/dev/logs-stage.mjs"], {
    encoding: "utf8",
    timeout: 10_000,
    env: { ...process.env, LOCAL_STAGE_BASE_URL: `https://${sensitive}.example` },
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /^\[logs-stage\] FAIL inputs\r?\n$/);
  assert.doesNotMatch(run.stdout + run.stderr, new RegExp(sensitive));
});
