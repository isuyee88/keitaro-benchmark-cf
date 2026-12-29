#!/usr/bin/env node
/**
 * trillion-cli.mjs —— Trillion Direct 官方 API 高频运营与止损 CLI 工具。
 *
 * 凭据来源（优先环境变量，其次仓库根目录 .dev.vars；绝不回显密钥）：
 *   TRILLION_API_KEY
 *
 * 协议约束：
 * - 固定使用 https://www.trillion.com/api.html（缺失 www 会重定向并丢弃 Authorization 头）；
 * - 全程严格串行调用，不并发请求；
 * - bl_subid 单次最多 30 个数字 SubID，自动分批串行执行。
 */
import fs from "node:fs";
import path from "node:path";

const BASE_URL = "https://www.trillion.com/api.html";
const MAX_SUBIDS_PER_CALL = 30;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadDevVarsFallback() {
  const varsPath = path.resolve(process.cwd(), ".dev.vars");
  const out = {};
  if (!fs.existsSync(varsPath)) return out;
  for (const line of fs.readFileSync(varsPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    out[trimmed.slice(0, eq).trim()] = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
  return out;
}

function resolveApiKey() {
  const fallback = loadDevVarsFallback();
  const key = (process.env.TRILLION_API_KEY || fallback.TRILLION_API_KEY || "").trim();
  if (!key) {
    throw new Error("Missing TRILLION_API_KEY in environment or .dev.vars.");
  }
  return key;
}

function parseFlags(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = "true";
      }
    } else {
      positional.push(token);
    }
  }
  return { positional, flags };
}

function splitCsv(val) {
  return String(val || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractApiError(json) {
  const raw = json?.errors;
  const first = Array.isArray(raw) ? raw[0] : raw && typeof raw === "object" ? raw : null;
  if (!first) return null;
  const code = String(first.code ?? first["error code"] ?? "").trim();
  const error = String(first.error ?? first.message ?? "").trim();
  if (!code && !error) return null;
  return { code: code || "unknown", error: error || "api error" };
}

async function callTrillion(apiKey, params) {
  const qs = new URLSearchParams({ type: "json" });
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v) !== "") qs.set(k, String(v));
  }
  const res = await fetch(`${BASE_URL}?${qs.toString()}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} non-JSON response (${text.length} bytes)`);
  }
  if (!res.ok && res.status !== 421) {
    throw new Error(`HTTP ${res.status} from mode=${params.mode}`);
  }
  return { status: res.status, json };
}

function pendingReportId(json) {
  const first = Array.isArray(json?.results) ? json.results[0] : null;
  if (!first || typeof first !== "object") return null;
  const id = String(first.Report_id ?? first.report_id ?? "").trim();
  if (!/^\d{1,20}$/.test(id)) return null;
  const status = String(first.Status ?? first.status ?? "").toLowerCase();
  return status === "processing" || !("Cost" in first || "Campaign" in first || "Traffic" in first) ? id : null;
}

async function handleReport(apiKey, flags) {
  const params = { mode: "report", groupby: flags.groupby || "day_keyword", limit: flags.limit || "1000" };
  if (flags.from && flags.to) {
    params.from_date = flags.from;
    params.to_date = flags.to;
  } else {
    params.period = flags.period || "last 7 days";
  }
  if (flags.campaign) params.campaign = flags.campaign;
  if (flags.folder) params.folder = flags.folder;

  const init = await callTrillion(apiKey, params);
  const initErr = extractApiError(init.json);
  if (initErr) throw new Error(`Trillion report error (${initErr.code}): ${initErr.error}`);

  const reportId = pendingReportId(init.json);
  if (!reportId) return { async: false, rows: init.json.results ?? [] };

  const maxPolls = Number(flags["max-polls"] || 12);
  const intervalMs = Number(flags["poll-ms"] || 2500);
  for (let i = 0; i < maxPolls; i++) {
    await sleep(intervalMs);
    const polled = await callTrillion(apiKey, {
      mode: "report_status",
      report_id: reportId,
      limit: flags.limit || "1000",
      offset: flags.offset || "0",
    });
    const err = extractApiError(polled.json);
    if (err?.code === "421") continue;
    if (err) throw new Error(`Trillion report_status error (${err.code}): ${err.error}`);
    const rows = Array.isArray(polled.json?.results) ? polled.json.results : [];
    if (rows.length > 0 && !pendingReportId(polled.json)) {
      return { async: true, reportId, count: rows.length, rows };
    }
    if (rows.length === 0 && i >= 2) {
      return { async: true, reportId, count: 0, rows: [] };
    }
  }
  return { async: true, reportId, status: "processing_timeout", hint: `Poll with: report-status --id ${reportId}` };
}

function buildUpdateTarget(flags) {
  if (flags.ron) return { mode: "update_ron", ron: flags.ron };
  if (flags.keyword && flags.geo && flags.traffic) {
    return {
      mode: "update_keyword",
      keyword: flags.keyword,
      geo_target: flags.geo.toLowerCase(),
      traffic_type: flags.traffic.toLowerCase(),
    };
  }
  throw new Error("Specify either --ron <name> or --keyword <kw> --geo <us> --traffic <all|desktop|mobile>");
}

async function handleBlacklist(apiKey, sub, flags) {
  if (sub !== "add" && sub !== "remove") throw new Error("Usage: blacklist <add|remove> --subids 111,222 ...");
  const target = buildUpdateTarget(flags);
  const subids = splitCsv(flags.subids);
  if (subids.length === 0 || subids.some((s) => !/^\d+$/.test(s))) {
    throw new Error("Provide numeric comma-separated --subids (e.g. --subids 12345,67890)");
  }
  const paramKey = sub === "add" ? "bl_subid" : "del_bl_subid";
  const batches = [];
  for (let i = 0; i < subids.length; i += MAX_SUBIDS_PER_CALL) {
    const chunk = subids.slice(i, i + MAX_SUBIDS_PER_CALL);
    const res = await callTrillion(apiKey, { ...target, [paramKey]: chunk.join(",") });
    const err = extractApiError(res.json);
    if (err) throw new Error(`Trillion ${target.mode} error (${err.code}): ${err.error}`);
    batches.push({ count: chunk.length, results: res.json.results ?? res.json });
    if (i + MAX_SUBIDS_PER_CALL < subids.length) await sleep(350);
  }
  return { ok: true, action: sub, totalSubids: subids.length, batches };
}

async function handleWhitelist(apiKey, sub, flags) {
  if (sub !== "add" && sub !== "remove") throw new Error("Usage: whitelist <add|remove> --subid 111 [--bid 0.25] ...");
  const target = buildUpdateTarget(flags);
  const subid = String(flags.subid || "").trim();
  if (!/^\d+$/.test(subid)) throw new Error("Provide numeric --subid");
  const extra =
    sub === "add"
      ? {
          wl_subid: subid,
          premium_bid:
            flags.bid ||
            (() => {
              throw new Error("whitelist add requires --bid <amount>");
            })(),
          ...(flags.other !== undefined ? { other_subid_traffic: flags.other } : {}),
        }
      : { del_wl_subid: subid };
  const res = await callTrillion(apiKey, { ...target, ...extra });
  const err = extractApiError(res.json);
  if (err) throw new Error(`Trillion ${target.mode} error (${err.code}): ${err.error}`);
  return { ok: true, action: sub, results: res.json.results ?? res.json };
}

async function main() {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const [cmd, sub] = positional;
  if (!cmd || cmd === "help" || flags.help) {
    console.log(
      "Usage: trillion-cli.mjs <balance|campaigns|report|report-status|opportunities|inventory|brands|blacklist|whitelist> [sub] [--flags]",
    );
    return;
  }
  const apiKey = resolveApiKey();
  let result;
  if (cmd === "balance") {
    result = (await callTrillion(apiKey, { mode: "get_balance" })).json;
  } else if (cmd === "campaigns") {
    const res = await callTrillion(apiKey, {
      mode: "list_campaigns",
      limit: flags.limit || "1000",
      offset: flags.offset || "0",
    });
    const err = extractApiError(res.json);
    if (err) throw new Error(`Trillion list_campaigns error (${err.code}): ${err.error}`);
    let rows = Array.isArray(res.json.results) ? res.json.results : [];
    if (flags.status) rows = rows.filter((r) => String(r.Status || "").toLowerCase() === flags.status.toLowerCase());
    if (flags.keyword) {
      const q = flags.keyword.toLowerCase();
      rows = rows.filter((r) =>
        String(r.Campaign || "")
          .toLowerCase()
          .includes(q),
      );
    }
    result = { count: rows.length, results: rows };
  } else if (cmd === "report") {
    result = await handleReport(apiKey, flags);
  } else if (cmd === "report-status") {
    if (!flags.id) throw new Error("Provide --id <reportId>");
    result = (
      await callTrillion(apiKey, {
        mode: "report_status",
        report_id: flags.id,
        limit: flags.limit || "1000",
        offset: flags.offset || "0",
      })
    ).json;
  } else if (cmd === "opportunities") {
    if (!flags.keyword || !flags.geo) throw new Error("Provide --keyword <kw> --geo <US> [--traffic all]");
    const res = await callTrillion(apiKey, {
      mode: "list_traffic_opportunities",
      keyword: flags.keyword,
      geo_target: flags.geo,
      traffic_type: flags.traffic || "all",
    });
    const err = extractApiError(res.json);
    if (err) throw new Error(`Trillion opportunities error (${err.code}): ${err.error}`);
    result = res.json;
  } else if (cmd === "inventory") {
    result = (await callTrillion(apiKey, { mode: "list_inventory" })).json;
  } else if (cmd === "brands") {
    const res = await callTrillion(apiKey, { mode: "list_brands" });
    let rows = Array.isArray(res.json.results) ? res.json.results : [];
    const total = rows.length;
    if (flags.search) {
      const q = flags.search.toLowerCase();
      rows = rows.filter(
        (r) =>
          String(r.keyword || "")
            .toLowerCase()
            .includes(q) ||
          String(r.brand || "")
            .toLowerCase()
            .includes(q) ||
          String(r.url || "")
            .toLowerCase()
            .includes(q),
      );
    }
    const limit = Number(flags.limit || 50);
    result = { total, matched: rows.length, results: rows.slice(0, limit) };
  } else if (cmd === "blacklist") {
    result = await handleBlacklist(apiKey, sub, flags);
  } else if (cmd === "whitelist") {
    result = await handleWhitelist(apiKey, sub, flags);
  } else {
    throw new Error(`Unknown command: ${cmd}`);
  }
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error("TRILLION_CLI_ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
