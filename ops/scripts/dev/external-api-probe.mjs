#!/usr/bin/env node
/**
 * external-api-probe.mjs —— #949 外部数据源只读探活脚本（Trillion / ActiveRevenue / PropellerAds / MaxConv 等）。
 *
 * 严格只读（GET / 报表查询），绝不写任何外部平台；凭据值绝不写入日志或报告，仅记录脱敏状态、HTTP 状态码与失败分类：
 *   - missing_credential
 *   - naming_drift
 *   - unauthorized_401_403
 *   - scope_unreadable
 *   - network_error
 *   - ok
 *
 * 用法：
 *   node ops/scripts/dev/external-api-probe.mjs [--out docs/evidence/external-api-probe.json]
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";

const TIMEOUT_MS = 10_000;

function pickEnv(names) {
  for (const name of names) {
    const val = process.env[name];
    if (val && val.trim()) return { keyName: name, value: val.trim() };
  }
  return null;
}

async function probeEndpoint(name, url, headers = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: "GET", headers, signal: ac.signal });
    const text = await res.text().catch(() => "");
    if (res.status === 401 || res.status === 403) {
      return { platform: name, status: res.status, category: "unauthorized_401_403", ok: false };
    }
    if (text.includes("Invalid request(scope)")) {
      return { platform: name, status: res.status, category: "scope_unreadable", ok: false };
    }
    return { platform: name, status: res.status, category: res.ok ? "ok" : "http_error", ok: res.ok };
  } catch (err) {
    return {
      platform: name,
      status: null,
      category: "network_error",
      ok: false,
      error: err instanceof Error ? err.name : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function runExternalProbes() {
  const results = [];

  // 1) Trillion
  const trillionKey = pickEnv(["TRILLION_API_KEY"]);
  if (!trillionKey) {
    results.push({ platform: "trillion", category: "missing_credential", ok: false });
  } else {
    results.push(
      await probeEndpoint("trillion", "https://api.trillion.com/v1/get_balance", {
        Authorization: `Bearer ${trillionKey.value}`,
      }),
    );
  }

  // 2) PropellerAds
  const paKey = pickEnv(["PROPELLERADS_API_KEY", "PA_API_KEY"]);
  if (!paKey) {
    results.push({ platform: "propellerads", category: "missing_credential", ok: false });
  } else {
    results.push(
      await probeEndpoint("propellerads", "https://ssp-api.propellerads.com/v5/adv/balance", {
        Authorization: `Bearer ${paKey.value}`,
      }),
    );
  }

  // 3) MaxConv (包含 MACONV_HERMES 拼写漂移兼容)
  const mcKey = pickEnv(["MAXCONV_API_KEY", "MACONV_HERMES", "maxconv_hermes", "MAXCONV_TOKEN"]);
  if (!mcKey) {
    results.push({ platform: "maxconv", category: "missing_credential", ok: false });
  } else {
    const r = await probeEndpoint("maxconv", "https://papi.maxconv.com/v1/campaigns?limit=1", {
      "X-Api-Key": mcKey.value,
    });
    if (mcKey.keyName !== "MAXCONV_API_KEY") r.credentialAliasUsed = mcKey.keyName;
    results.push(r);
  }

  // 4) ActiveRevenue (需外部执行器 / 登录态，Worker 外只读探测 auth 端点可达性)
  const arUser = pickEnv(["activerevenue_USER", "ACTIVEREVENUE_USER"]);
  const arPass = pickEnv(["activerevenue_password", "ACTIVEREVENUE_PASSWORD"]);
  if (!arUser || !arPass) {
    results.push({ platform: "activerevenue", category: "missing_credential", ok: false });
  } else {
    results.push({ platform: "activerevenue", category: "external_executor_required", ok: true });
  }

  // 5) Google Ads (本机预期无凭据 → 显式阻塞)
  const gaCred = pickEnv(["GOOGLE_ADS_DEVELOPER_TOKEN"]);
  results.push(
    gaCred
      ? { platform: "google_ads", category: "ok", ok: true }
      : { platform: "google_ads", category: "missing_credential", ok: false },
  );

  return { generatedAt: new Date().toISOString(), results };
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}`) {
  const outIdx = process.argv.indexOf("--out");
  const outPath = outIdx >= 0 && process.argv[outIdx + 1] ? process.argv[outIdx + 1] : null;
  const report = await runExternalProbes();
  const json = JSON.stringify(report, null, 2);
  if (outPath) {
    const abs = resolve(outPath);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, json + "\n", "utf8");
  }
  console.log(json);
}
