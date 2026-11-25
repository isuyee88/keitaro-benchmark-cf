#!/usr/bin/env node
// Short outbound subid 本地远程联调验收：签发链接 → 一次点击 → 26 位 subid → postback → 转化/点击归因回读。
// 由 stage-verify.mjs 调用；只接受 loopback base 与显式环境变量，不打印凭据。
// 需要：STAGE_ADMIN_USERNAME / STAGE_ADMIN_PASSWORD、POSTBACK_KEY、STAGE_CLICK_FIXTURE_FILE
// （JSON: {campaignId, flowId, offerId}，均为已存在的受控对象；Flow 须直接出 Offer、无 Landing，
//  这样单次点击即到达携带 subid 的出站 URL）。
import { readFileSync, writeFileSync } from "node:fs";
import { decodeOutboundSubIdToUuid } from "../../../src/lib/crockford-base32.ts";

const base = process.env.LOCAL_STAGE_BASE_URL;
const head = process.env.LOCAL_STAGE_HEAD;
const tree = process.env.LOCAL_STAGE_TREE;
const evidenceFile = process.env.LOCAL_STAGE_EVIDENCE_FILE;
const username = process.env.STAGE_ADMIN_USERNAME;
const password = process.env.STAGE_ADMIN_PASSWORD;
const postbackKey = process.env.POSTBACK_KEY;
const fixtureFile = process.env.STAGE_CLICK_FIXTURE_FILE;

if (!base || !head || !tree || !evidenceFile) throw new Error("stage environment is incomplete");
if (!username || !password) throw new Error("stage admin credentials are required");
if (!postbackKey) throw new Error("stage postback key is required");
if (!fixtureFile) throw new Error("stage click fixture file is required");

let fixture;
try {
  fixture = JSON.parse(readFileSync(fixtureFile, "utf8"));
} catch {
  throw new Error("stage click fixture is not valid JSON");
}
const identifier = (value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value);
for (const key of ["campaignId", "flowId", "offerId"])
  if (!identifier(fixture?.[key])) throw new Error(`stage click fixture ${key} is invalid`);

const checks = [];
const record = (name) => checks.push({ name, status: 0 });
let adminToken = "";

async function request(path, { method = "GET", body, auth = true, timeout = 60_000 } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (auth) headers.authorization = `Bearer ${adminToken}`;
  const response = await fetch(base + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON bodies are validated by status only */
  }
  return { status: response.status, json };
}

// dev:remote fixes ENVIRONMENT=prod and resolves the remote D1/AE/KV bindings; a degraded db
// means the business assertions would not be real read/write evidence.
const health = await request("/api/health", { auth: false });
if (
  health.status !== 200 ||
  health.json?.status !== "ok" ||
  health.json?.environment !== "prod" ||
  typeof health.json?.db !== "string" ||
  ["unreachable", "missing-schema-version"].includes(health.json.db)
)
  throw new Error("stage base is not a dev:remote server with a reachable D1");
record("remote-bindings");

const login = await request("/api/admin/auth/login", {
  method: "POST",
  auth: false,
  body: { username, password },
});
if (login.status !== 200 || typeof login.json?.token !== "string")
  throw new Error(`admin login failed: HTTP ${login.status}`);
adminToken = login.json.token;
record("admin-login");

const issued = await request("/api/admin/tracking-links", {
  method: "POST",
  body: { campaignId: fixture.campaignId, flowId: fixture.flowId, offerId: fixture.offerId },
});
if (issued.status !== 200 || issued.json?.ok !== true || typeof issued.json?.url !== "string")
  throw new Error(`tracking link issuance failed: HTTP ${issued.status}`);
record("issue-tracking-link");

let link;
try {
  link = new URL(issued.json.url);
} catch {
  throw new Error("tracking link URL is invalid");
}
if (
  link.origin !== base ||
  link.username ||
  link.password ||
  link.search ||
  link.hash ||
  !/^\/c\/[A-Za-z0-9_.-]+$/.test(link.pathname)
)
  throw new Error("tracking link is not a same-origin click path");

const clicked = await fetch(link.toString(), {
  redirect: "manual",
  headers: { "user-agent": "short-subid-stage" },
  signal: AbortSignal.timeout(30_000),
});
if (clicked.status !== 302) throw new Error(`click did not redirect: HTTP ${clicked.status}`);
record("click-302");

let destination;
try {
  destination = new URL(clicked.headers.get("location"));
} catch {
  throw new Error("click response has no valid destination");
}
if (destination.username || destination.password) throw new Error("destination contains credentials");
const tokens = destination.searchParams.getAll("subid");
if (tokens.length !== 1) throw new Error("destination must carry exactly one subid");
const subid = tokens[0];
if (!/^[0-9A-HJKMNP-TV-Z]{26}$/i.test(subid)) throw new Error("outbound subid is not a 26-char click reference");
const clickId = decodeOutboundSubIdToUuid(subid);
if (!clickId) throw new Error("outbound subid does not decode to a UUID");
record("outbound-subid-26");

const conversionId = `stage-short-subid-${Date.now()}`;
const postback = await fetch(base + "/api/postback", {
  method: "POST",
  headers: { "x-postback-key": postbackKey, "content-type": "application/json" },
  body: JSON.stringify({ clickId: subid, conversionId, status: "sale" }),
  signal: AbortSignal.timeout(30_000),
});
const postbackBody = await postback.json().catch(() => null);
if (postback.status !== 200) throw new Error(`postback failed: HTTP ${postback.status}`);
if (postbackBody?.meta?.clickId !== clickId)
  throw new Error("postback did not resolve the short subid to the click UUID");
record("postback-200-meta-click-id");

const since = new Date(Date.now() - 3600_000).toISOString();
const conversions = await request(
  `/api/admin/conversions?since_iso=${encodeURIComponent(since)}&conversion_id=${encodeURIComponent(conversionId)}&limit=1`,
);
const conversion = conversions.json?.rows?.[0];
if (conversions.status !== 200 || !conversion || conversion.clickId !== clickId)
  throw new Error("conversion row was not written for the decoded click UUID");
record("conversion-written");

// AE materialization is asynchronous; poll the same click log the UI reads.
let click = null;
for (let attempt = 0; attempt < 12 && !click; attempt += 1) {
  const clicks = await request(
    `/api/admin/clicks?since_iso=${encodeURIComponent(since)}&campaign_id=${encodeURIComponent(fixture.campaignId)}&limit=200`,
  );
  if (clicks.status === 200 && Array.isArray(clicks.json?.rows))
    click = clicks.json.rows.find((row) => row.clickId === clickId) ?? null;
  if (!click) await new Promise((resolve) => setTimeout(resolve, 5000));
}
if (!click) throw new Error("click log did not materialize");
record("click-log-read");

const normalized = (value) => (value == null ? "" : String(value));
const attribution = ["campaignId", "offerId", "flowId", "landingId", "sourceId"];
if (attribution.some((field) => normalized(conversion[field]) !== normalized(click[field])))
  throw new Error("conversion attribution does not match the click log");
if (normalized(click.campaignId) !== fixture.campaignId || normalized(click.flowId) !== fixture.flowId)
  throw new Error("click attribution does not match the fixture campaign/flow");
record("attribution-match");

writeFileSync(
  evidenceFile,
  JSON.stringify(
    {
      base,
      environment: "remote",
      sourceTree: tree,
      remoteBindings: true,
      mocked: false,
      checks,
    },
    null,
    2,
  ) + "\n",
);
console.log(JSON.stringify({ ok: true, checks: checks.map((check) => check.name), head }));
