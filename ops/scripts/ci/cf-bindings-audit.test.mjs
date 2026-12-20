import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import { auditWranglerConfig, stripJsonc } from "./cf-bindings-audit.mjs";

test("repo wrangler.jsonc passes full Cloudflare module audit", () => {
  const config = JSON.parse(stripJsonc(readFileSync(resolve("wrangler.jsonc"), "utf8")));
  const migrations = readdirSync(resolve("migrations")).filter((f) => f.endsWith(".sql"));
  const res = auditWranglerConfig(config, migrations);
  assert.equal(res.ok, true, `Unexpected audit issues: ${res.issues.join("; ")}`);
});

test("auditWranglerConfig catches prod/preview KV collision and TTL mismatch", () => {
  const bad = {
    observability: { enabled: true, redact_query_string: true },
    vars: {
      CLICK_CONFIG_CACHE_TTL: "3600",
      CLICK_ID_FORMAT: "unified",
      OUTBOUND_SUBID_MODE: "short",
    },
    d1_databases: [{ database_id: "prod-d1", migrations_dir: "migrations" }],
    kv_namespaces: [{ binding: "DOMAIN_CONFIG_CACHE", id: "same-kv" }],
    analytics_engine_datasets: [{ binding: "CLICK_AE", dataset: "ae1" }],
    analytics: { binding: "ANALYTICS_SQL" },
    durable_objects: { bindings: [{ class_name: "UniqueShard" }] },
    previews: {
      vars: { CLICK_CONFIG_CACHE_TTL: "300" },
      d1_databases: [{ database_id: "prev-d1" }],
      kv_namespaces: [{ binding: "DOMAIN_CONFIG_CACHE", id: "same-kv" }],
      analytics_engine_datasets: [{ binding: "CLICK_AE", dataset: "ae1" }],
      analytics: { binding: "ANALYTICS_SQL" },
      durable_objects: { bindings: [{ class_name: "UniqueShard" }] },
    },
  };
  const res = auditWranglerConfig(bad, ["0000_init.sql"]);
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.includes("DOMAIN_CONFIG_CACHE")));
  assert.ok(res.issues.some((i) => i.includes("CLICK_CONFIG_CACHE_TTL 不一致")));
});

test("auditWranglerConfig catches workers_dev enabled and preview/prod isolation collisions (#1749 P1)", () => {
  const bad = {
    workers_dev: true,
    observability: { enabled: true, redact_query_string: true },
    vars: {
      TRACKER_ORIGIN: "https://p.isuyee.com",
      CLICK_CONFIG_CACHE_TTL: "300",
      CLICK_ID_FORMAT: "unified",
      OUTBOUND_SUBID_MODE: "short",
    },
    flagship: [{ binding: "FLAGS", app_id: "prod-flagship-id" }],
    ratelimits: [{ name: "ADMIN_RATE_LIMITER", namespace_id: "1002" }],
    d1_databases: [{ database_id: "prod-d1", migrations_dir: "migrations" }],
    kv_namespaces: [
      { binding: "DOMAIN_CONFIG_CACHE", id: "p-kv-1" },
      { binding: "LANDING_PAGE_CACHE", id: "p-kv-2" },
      { binding: "IP_DB_CACHE", id: "p-kv-3" },
    ],
    analytics_engine_datasets: [
      { binding: "CLICK_AE", dataset: "ae1" },
      { binding: "PROGRESSION_AE", dataset: "ae2" },
    ],
    analytics: { binding: "ANALYTICS_SQL" },
    durable_objects: {
      bindings: [
        { class_name: "UniqueShard" },
        { class_name: "ClickContextShard" },
        { class_name: "GlobalUniqueShard" },
      ],
    },
    previews: {
      vars: {
        TRACKER_ORIGIN: "https://p.isuyee.com",
        CLICK_CONFIG_CACHE_TTL: "300",
        CLICK_ID_FORMAT: "unified",
        OUTBOUND_SUBID_MODE: "short",
      },
      flagship: [{ binding: "FLAGS", app_id: "prod-flagship-id" }],
      ratelimits: [{ name: "ADMIN_RATE_LIMITER", namespace_id: "1002" }],
      d1_databases: [{ database_id: "prev-d1" }],
      kv_namespaces: [
        { binding: "DOMAIN_CONFIG_CACHE", id: "v-kv-1" },
        { binding: "LANDING_PAGE_CACHE", id: "v-kv-2" },
        { binding: "IP_DB_CACHE", id: "v-kv-3" },
      ],
      analytics_engine_datasets: [
        { binding: "CLICK_AE", dataset: "ae1-prev" },
        { binding: "PROGRESSION_AE", dataset: "ae2-prev" },
      ],
      analytics: { binding: "ANALYTICS_SQL" },
      durable_objects: {
        bindings: [
          { class_name: "UniqueShard" },
          { class_name: "ClickContextShard" },
          { class_name: "GlobalUniqueShard" },
        ],
      },
    },
  };
  const res = auditWranglerConfig(bad, ["0000_init.sql"]);
  assert.equal(res.ok, false);
  assert.ok(res.issues.some((i) => i.includes("workers_dev: false")));
  assert.ok(res.issues.some((i) => i.includes("TRACKER_ORIGIN")));
  assert.ok(res.issues.some((i) => i.includes("flagship app_id")));
  assert.ok(res.issues.some((i) => i.includes("namespace_id")));
});
