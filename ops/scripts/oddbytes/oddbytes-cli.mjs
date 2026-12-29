#!/usr/bin/env node
/**
 * oddbytes-cli.mjs —— OddBytes 双协议 CLI（SOAP v3 报表/计划/目标 + REST v1 媒体位止损/否定词/拓词）。
 *
 * 凭据来源（优先环境变量，其次仓库根目录 .dev.vars；绝不回显密钥）：
 * - SOAP v3（status / campaigns / targets / report / soap-suggest）仅需 1 个变量：
 *     ODDBYTES_API_KEY
 * - REST v1（accounts / suggest / map-domains / placements / negatives）支持单变量或三变量：
 *     ODDBYTES_API_AUTH="30569:username:password"
 *     或 ODDBYTES_ACCOUNT_ID + ODDBYTES_API_USERNAME + ODDBYTES_API_PASSWORD
 */
import fs from "node:fs";
import path from "node:path";

const REST_HOST = "https://platform.oddbytes.com";
const SOAP_BASE = "https://api.oddbytes.com/?v3=";
const MAX_REPORT_DAYS = 14;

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

function resolveSoapApiKey() {
  const fb = loadDevVarsFallback();
  const key = (process.env.ODDBYTES_API_KEY || fb.ODDBYTES_API_KEY || "").trim();
  if (!key) throw new Error("Missing ODDBYTES_API_KEY in env or .dev.vars.");
  return key;
}

function resolveRestCreds() {
  const fb = loadDevVarsFallback();
  const compact = (process.env.ODDBYTES_API_AUTH || fb.ODDBYTES_API_AUTH || "").trim();
  if (compact) {
    const i1 = compact.indexOf(":");
    const i2 = i1 > 0 ? compact.indexOf(":", i1 + 1) : -1;
    if (i1 > 0 && i2 > i1 + 1) {
      const accountId = compact.slice(0, i1).trim();
      const username = compact.slice(i1 + 1, i2).trim();
      const password = compact.slice(i2 + 1);
      if (accountId && username && password) return { accountId, username, password };
    }
  }
  const accountId = (process.env.ODDBYTES_ACCOUNT_ID || fb.ODDBYTES_ACCOUNT_ID || "").trim();
  const username = (process.env.ODDBYTES_API_USERNAME || fb.ODDBYTES_API_USERNAME || "").trim();
  const password = (process.env.ODDBYTES_API_PASSWORD || fb.ODDBYTES_API_PASSWORD || "").trim();
  if (!accountId || !username || !password) {
    throw new Error(
      "Missing OddBytes REST v1 credentials. Set ODDBYTES_API_AUTH=accountId:username:password (or ODDBYTES_ACCOUNT_ID/ODDBYTES_API_USERNAME/ODDBYTES_API_PASSWORD).",
    );
  }
  return { accountId, username, password };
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

function escapeXml(v) {
  return String(v)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeXml(v) {
  return String(v)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

async function callSoap(apiKey, service, action, innerBody) {
  const ns = `${SOAP_BASE}${service}`;
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tns="${ns}">` +
    `<soap:Header><tns:AuthenticateRequest><apiKey>${escapeXml(apiKey)}</apiKey></tns:AuthenticateRequest></soap:Header>` +
    `<soap:Body>${innerBody}</soap:Body>` +
    `</soap:Envelope>`;
  const res = await fetch(ns, {
    method: "POST",
    headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: `"${ns}#${action}"` },
    body: xml,
  });
  const text = await res.text();
  const fault = /<(?:\w+:)?faultstring\b[^>]*>([\s\S]*?)<\/(?:\w+:)?faultstring>/i.exec(text);
  if (fault) throw new Error(`SOAP fault (${service}.${action}): ${decodeXml(fault[1]).trim()}`);
  if (!res.ok) throw new Error(`HTTP ${res.status} from SOAP ${service}.${action}`);
  return text;
}

function parseSoapItems(xml, extra = {}) {
  const rows = [];
  const itemRe = /<(?:\w+:)?item\b[^>]*>([\s\S]*?)<\/(?:\w+:)?item>/gi;
  const fieldRe = /<(?:\w+:)?([A-Za-z][A-Za-z0-9_]*)\b[^>]*>([^<]*)<\/(?:\w+:)?\1>/g;
  for (const m of xml.matchAll(itemRe)) {
    const obj = { ...extra };
    let count = 0;
    for (const f of (m[1] || "").matchAll(fieldRe)) {
      const val = decodeXml(f[2]).trim();
      if (val !== "") {
        obj[f[1]] = val;
        count++;
      }
    }
    if (count > 0) rows.push(obj);
  }
  return rows;
}

function extractSingleTag(xml, tag) {
  const m = new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>([^<]*)<\\/(?:\\w+:)?${tag}>`, "i").exec(xml);
  return m ? decodeXml(m[1]).trim() : null;
}

function listIsoDays(from, to) {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) {
    throw new Error("Invalid --from / --to date (expected YYYY-MM-DD with from <= to)");
  }
  const days = [];
  for (let ms = start; ms <= end && days.length < MAX_REPORT_DAYS; ms += 86_400_000) {
    days.push(new Date(ms).toISOString().slice(0, 10));
  }
  return days;
}

async function handleSoapReport(apiKey, flags) {
  const today = new Date().toISOString().slice(0, 10);
  const from = flags.from || today;
  const to = flags.to || from;
  const days = listIsoDays(from, to);
  const rows = [];
  for (const day of days) {
    const xml = await callSoap(
      apiKey,
      "reports",
      "getDailyTargetsStats",
      `<tns:getDailyTargetsStats><parameters><date>${escapeXml(day)}</date></parameters></tns:getDailyTargetsStats>`,
    );
    rows.push(...parseSoapItems(xml, { date: day }));
  }
  const totalCost = Number(rows.reduce((s, r) => s + Number(r.cost || 0), 0).toFixed(4));
  const totalClicks = rows.reduce((s, r) => s + Number(r.clicks || 0), 0);
  const totalImpressions = rows.reduce((s, r) => s + Number(r.impressions || 0), 0);
  return { days, count: rows.length, totalImpressions, totalClicks, totalCost, rows };
}

async function handleSoapCampaigns(apiKey, flags) {
  const idsXml = await callSoap(
    apiKey,
    "campaigns",
    "getCampaignIds",
    `<tns:getCampaignIds><parameters><includeDeleted>false</includeDeleted></parameters></tns:getCampaignIds>`,
  );
  const ids = [...idsXml.matchAll(/<(?:\w+:)?item\b[^>]*>(\d+)<\/(?:\w+:)?item>/gi)].map((m) => m[1]);
  if (ids.length === 0) return { count: 0, campaigns: [] };
  const slice = ids.slice(0, 300);
  const itemsXml = slice.map((id) => `<item>${id}</item>`).join("");
  const fetchStats = flags.stats === "true" ? "true" : "false";
  const detailXml = await callSoap(
    apiKey,
    "campaigns",
    "getCampaigns",
    `<tns:getCampaigns><parameters><campaignIds>${itemsXml}</campaignIds><fetchStats>${fetchStats}</fetchStats></parameters></tns:getCampaigns>`,
  );
  const campaigns = parseSoapItems(detailXml).filter((r) => r.id && r.name);
  return { count: campaigns.length, totalIds: ids.length, campaigns };
}

async function callRest(creds, methodPath, { method = "GET", body } = {}) {
  const url = `${REST_HOST}/api/v1/${encodeURIComponent(creds.accountId)}/${methodPath}`;
  const auth = `Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString("base64")}`;
  const res = await fetch(url, {
    method,
    headers: { Authorization: auth, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text.slice(0, 1000) };
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${methodPath}: ${JSON.stringify(json)}`);
  return json;
}

async function handlePlacements(creds, sub, flags) {
  const level = flags.level || "campaigns";
  if (sub === "list") {
    const qs = new URLSearchParams({ itemLevel: level });
    if (flags.id) qs.set("itemId", flags.id);
    if (flags.limit) qs.set("limit", flags.limit);
    return callRest(creds, `placementTargeting?${qs.toString()}`);
  }
  if (sub === "exclude" || sub === "include") {
    const domains = splitCsv(flags.domains);
    if (domains.length === 0) throw new Error("Provide --domains a.com,b.com");
    const payload = {
      itemLevel: level,
      ...(level !== "accounts" && flags.id ? { itemId: Number(flags.id) } : {}),
      placementMatchType: flags["match-type"] || "DOMAIN",
      placementMatchingPattern: flags.pattern || "EXACT",
      placementMatchingPatterns: domains,
      placementTargeting: sub === "exclude" ? "EXCLUDED" : "INCLUDED",
      placementAdunitTypes: flags.adunit || "ANY",
      actionType: flags.override === "true" ? "OVERRIDE" : "APPEND",
    };
    return callRest(creds, "placementTargeting", { method: "POST", body: payload });
  }
  throw new Error(`Unknown placements subcommand: ${sub}`);
}

async function handleNegatives(creds, sub, flags) {
  if (sub === "list") return callRest(creds, "negativeKeywords");
  const keywords = splitCsv(flags.keywords);
  if (keywords.length === 0) throw new Error("Provide --keywords k1,k2");
  if (sub === "add") return callRest(creds, "negativeKeywords", { method: "POST", body: { keywords } });
  if (sub === "remove") return callRest(creds, "negativeKeywords", { method: "DELETE", body: { keywords } });
  throw new Error(`Unknown negatives subcommand: ${sub}`);
}

async function main() {
  const { positional, flags } = parseFlags(process.argv.slice(2));
  const [cmd, sub] = positional;
  if (!cmd || cmd === "help" || flags.help) {
    console.log(
      "Usage: oddbytes-cli.mjs <status|campaigns|report|soap-suggest|accounts|suggest|map-domains|placements|negatives> [sub] [--flags]",
    );
    return;
  }

  let result;
  if (cmd === "status") {
    const key = resolveSoapApiKey();
    const statusXml = await callSoap(key, "system", "getAccountStatus", "<tns:getAccountStatus/>");
    const userXml = await callSoap(key, "system", "getUsername", "<tns:getUsername/>");
    result = { status: extractSingleTag(statusXml, "status"), username: extractSingleTag(userXml, "username") };
  } else if (cmd === "campaigns") {
    result = await handleSoapCampaigns(resolveSoapApiKey(), flags);
  } else if (cmd === "report") {
    result = await handleSoapReport(resolveSoapApiKey(), flags);
  } else if (cmd === "soap-suggest") {
    if (!flags.pattern) throw new Error("Provide --pattern <keyword> [--region US] [--type PUSH]");
    const xml = await callSoap(
      resolveSoapApiKey(),
      "targets",
      "getSuggested",
      `<tns:getSuggested><parameters><pattern>${escapeXml(flags.pattern)}</pattern><regionCode>${escapeXml(flags.region || "US")}</regionCode><creativeType>${escapeXml(flags.type || "PUSH")}</creativeType></parameters></tns:getSuggested>`,
    );
    const items = parseSoapItems(xml);
    result = { count: items.length, targets: items };
  } else if (cmd === "accounts") {
    result = await callRest(resolveRestCreds(), "Accounts");
  } else if (cmd === "suggest") {
    const body = {
      suggestionType: flags.mode || "activity",
      creative_type: flags.type || "PUSH",
      ...(flags.query !== undefined ? { search_keyword: flags.query } : {}),
    };
    result = await callRest(resolveRestCreds(), "KeywordsSuggest", { method: "POST", body });
  } else if (cmd === "map-domains") {
    const ids = splitCsv(flags.ids);
    const domains = splitCsv(flags.domains);
    if (ids.length > 0)
      result = await callRest(resolveRestCreds(), "DomainMapping", { method: "POST", body: { domainIds: ids } });
    else if (domains.length > 0)
      result = await callRest(resolveRestCreds(), "DomainMapping", { method: "POST", body: { domains } });
    else throw new Error("Provide either --ids or --domains");
  } else if (cmd === "placements") {
    result = await handlePlacements(resolveRestCreds(), sub, flags);
  } else if (cmd === "negatives") {
    result = await handleNegatives(resolveRestCreds(), sub, flags);
  } else {
    throw new Error(`Unknown command: ${cmd}`);
  }
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error("ODDBYTES_CLI_ERROR:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
