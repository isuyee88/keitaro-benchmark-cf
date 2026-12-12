#!/usr/bin/env node
/**
 * ops/scripts/ci/three-plane-smoke.mjs
 *
 * 最小化三平面联通与防串号验收脚本：
 *   1) Tracker 平面（/api/health + /api/v1/capabilities + W3C traceparent 传播）
 *   2) Agent Hub 平面（/health）
 *   3) EmDash 平面（/go 并发 2 名独立访客：302 + anti-mixup private/no-store + 互不相同的 click_id）
 */
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

export function buildW3cTraceparent() {
  const traceId = randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");
  return { traceId, spanId, traceparent: `00-${traceId}-${spanId}-01` };
}

export function verifyAntiMixupHeaders(headers) {
  const cc = (headers.get("cache-control") ?? "").toLowerCase();
  const hasNoStore = cc.includes("no-store");
  const hasPrivate = cc.includes("private");
  return { ok: hasNoStore && hasPrivate, cacheControl: cc || null };
}

export function extractClickIdFromLocation(location) {
  if (!location) return null;
  try {
    const u = new URL(location);
    for (const key of ["subid", "clickid", "click_id", "uid"]) {
      const val = u.searchParams.get(key)?.trim();
      if (val) return val;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseThreePlaneArgs(argv) {
  const out = {
    trackerOrigin: "https://p.isuyee.com",
    emdashOrigin: "https://em.isuyee.com",
    agentOrigin: "https://agent.isuyee.com",
    trackerReadKey: process.env.TRACKER_KEY_AGENT_READ ?? "",
    goPath: "",
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--tracker" && argv[i + 1]) out.trackerOrigin = argv[++i].replace(/\/+$/, "");
    else if (a === "--emdash" && argv[i + 1]) out.emdashOrigin = argv[++i].replace(/\/+$/, "");
    else if (a === "--agent" && argv[i + 1]) out.agentOrigin = argv[++i].replace(/\/+$/, "");
    else if (a === "--read-key" && argv[i + 1]) out.trackerReadKey = argv[++i];
    else if (a === "--go-path" && argv[i + 1]) out.goPath = argv[++i];
  }
  return out;
}

async function checkJsonHealth(origin, path, fetchImpl) {
  try {
    const res = await fetchImpl(`${origin}${path}`, { redirect: "manual" });
    const body = await res.json().catch(() => null);
    const ok = res.status === 200 && body?.status === "ok";
    return { ok, status: res.status, db: body?.db ?? null, service: body?.service ?? null };
  } catch (err) {
    return { ok: false, status: 0, error: String(err?.message ?? err).slice(0, 160) };
  }
}

async function checkTrackerCapabilities(origin, readKey, fetchImpl) {
  if (!readKey) return { ok: true, skipped: true, reason: "no_read_key" };
  const { traceId, traceparent } = buildW3cTraceparent();
  try {
    const res = await fetchImpl(`${origin}/api/v1/capabilities`, {
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${readKey}`,
        traceparent,
      },
    });
    const body = await res.json().catch(() => null);
    const echoedTraceId = (res.headers.get("x-trace-id") ?? "").trim().toLowerCase();
    const noStore = (res.headers.get("cache-control") ?? "").toLowerCase().includes("no-store");
    const ok = res.status === 200 && body?.ok === true && body?.data?.apiVersion === "v1" && noStore;
    return {
      ok,
      skipped: false,
      status: res.status,
      tracePropagated: echoedTraceId === traceId,
      noStore,
    };
  } catch (err) {
    return { ok: false, skipped: false, status: 0, error: String(err?.message ?? err).slice(0, 160) };
  }
}

async function checkEmdashGoIsolation(origin, goPath, fetchImpl) {
  if (!goPath) return { ok: true, skipped: true, reason: "no_go_path", clickIds: [] };
  const target = `${origin}${goPath.startsWith("/") ? goPath : `/${goPath}`}`;
  const req = (ua) =>
    fetchImpl(target, {
      redirect: "manual",
      headers: {
        "user-agent": ua,
        referer: `${origin}/`,
        "sec-fetch-site": "same-origin",
      },
    });
  try {
    const [r1, r2] = await Promise.all([req("Mozilla/5.0 ThreePlaneSmoke/1"), req("Mozilla/5.0 ThreePlaneSmoke/2")]);
    if (r1.status !== 302 || r2.status !== 302) {
      return { ok: false, skipped: false, reason: "non_302", statuses: [r1.status, r2.status], clickIds: [] };
    }
    const h1 = verifyAntiMixupHeaders(r1.headers);
    const h2 = verifyAntiMixupHeaders(r2.headers);
    if (!h1.ok || !h2.ok) {
      return {
        ok: false,
        skipped: false,
        reason: "missing_anti_mixup_headers",
        cacheControls: [h1.cacheControl, h2.cacheControl],
        clickIds: [],
      };
    }
    const c1 = extractClickIdFromLocation(r1.headers.get("location"));
    const c2 = extractClickIdFromLocation(r2.headers.get("location"));
    if (!c1 || !c2) {
      return { ok: false, skipped: false, reason: "missing_click_id", clickIds: [c1, c2] };
    }
    if (c1 === c2) {
      return { ok: false, skipped: false, reason: "duplicate_click_id_mixup", clickIds: [c1, c2] };
    }
    return { ok: true, skipped: false, reason: null, clickIds: [c1, c2] };
  } catch (err) {
    return {
      ok: false,
      skipped: false,
      reason: "fetch_error",
      error: String(err?.message ?? err).slice(0, 160),
      clickIds: [],
    };
  }
}

export async function runThreePlaneSmoke(opts, fetchImpl = fetch) {
  const [trackerHealth, trackerCapabilities, agentHealth, emdashGoIsolation] = await Promise.all([
    checkJsonHealth(opts.trackerOrigin, "/api/health", fetchImpl),
    checkTrackerCapabilities(opts.trackerOrigin, opts.trackerReadKey, fetchImpl),
    checkJsonHealth(opts.agentOrigin, "/health", fetchImpl),
    checkEmdashGoIsolation(opts.emdashOrigin, opts.goPath, fetchImpl),
  ]);

  const ok = Boolean(trackerHealth.ok && trackerCapabilities.ok && agentHealth.ok && emdashGoIsolation.ok);
  return {
    ok,
    checkedAt: new Date().toISOString(),
    origins: {
      tracker: opts.trackerOrigin,
      emdash: opts.emdashOrigin,
      agent: opts.agentOrigin,
    },
    checks: {
      trackerHealth,
      trackerCapabilities,
      agentHealth,
      emdashGoIsolation,
    },
  };
}

async function main() {
  const opts = parseThreePlaneArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "Usage: node ops/scripts/ci/three-plane-smoke.mjs [--tracker URL] [--emdash URL] [--agent URL] [--read-key KEY] [--go-path /go?offer_id=...]",
    );
    return;
  }
  const report = await runThreePlaneSmoke(opts);
  console.log(JSON.stringify(report, null, 2));
  if (!report.ok) process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
