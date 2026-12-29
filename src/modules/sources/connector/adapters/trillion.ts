/**
 * adapters/trillion.ts —— #950 Trillion Direct 只读成本与余额适配器（线上实测对齐）。
 *
 * 线上契约要点（2026-12-29 实测 https://www.trillion.com/api.html）：
 * - 必须带 `www.`（无 www 会 301 重定向并丢弃 Authorization: Bearer 头）；
 * - 报表使用 `mode=report&groupby=day_keyword&from_date=YYYY-MM-DD&to_date=YYYY-MM-DD&type=json`；
 * - 响应可能是同步数据行（满页串行翻页），或异步排队 `[{Report_id, Status: "Processing"}]`（串行轮询 `mode=report_status`，超时抛错不静默丢钱）；
 * - 同步/异步行键为 PascalCase（`Campaign` / `Date` / `Traffic` / `Cost`），同时兼容旧版 XML 属性与小写 JSON。
 */
import { extractArrayRows, normalizeCostRow, toNum, toStr, type RowFieldMapping } from "../normalize";
import { assertIsoDateRange } from "./date-range";
import {
  ADAPTER_MAX_PAGES,
  ADAPTER_REQUEST_TIMEOUT_MS,
  AdapterHttpError,
  buildQuery,
  isJsonRecord,
  parseJsonBody,
  redactTransportError,
} from "./http";
import type {
  CostSyncRange,
  SourceBalance,
  SourceCostRecord,
  SourceFetchContext,
  TrafficSourceConnector,
  TrafficSourceConnectorConfig,
} from "../types";

const DEFAULT_TRILLION_BASE = "https://www.trillion.com/api.html";
const PAGE_LIMIT = 1000;
const MAX_POLL_ATTEMPTS = 4;
const DEFAULT_POLL_DELAY_MS = 1_500;
const REPORT_BUSY_CODE = "421";

const TRILLION_FIELDS: RowFieldMapping = {
  campaignId: ["campaign_id", "campaignid", "id", "folder_id", "campaign"],
  campaignName: ["campaign_name", "campaignname", "campaign", "name"],
  date: ["date", "day", "stat_date"],
  clicks: ["traffic", "clicks", "visits", "redirects"],
  impressions: ["impressions", "views"],
  spend: ["cost", "spend", "amount", "spent"],
  zoneId: ["subid", "zone_id", "zone", "keyword"],
};

const DATA_KEYS = ["campaign", "campaign_id", "campaignid", "cost", "spend", "traffic", "clicks", "date", "day"];

/** 解析 Trillion `<result attr="val" .../>` XML 属性节点为小写键对象数组。 */
export function parseXmlAttributeResults(xml: string): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  const nodePattern = /<result\b([^>]*?)\/?>/gi;
  const attrPattern = /([A-Za-z0-9_:-]+)="([^"]*)"/g;
  for (const match of xml.matchAll(nodePattern)) {
    const obj: Record<string, string> = {};
    for (const attr of match[1].matchAll(attrPattern)) {
      obj[attr[1].toLowerCase()] = attr[2].trim();
    }
    if (Object.keys(obj).length > 0) rows.push(obj);
  }
  return rows;
}

function lowercaseKeys(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(row)) {
    out[key.toLowerCase()] = val;
  }
  return out;
}

function extractTrillionApiError(parsed: unknown): { code: string; message: string } | null {
  if (!isJsonRecord(parsed)) return null;
  const rawErrors = parsed.errors;
  const first = Array.isArray(rawErrors) ? rawErrors[0] : isJsonRecord(rawErrors) ? rawErrors : null;
  if (!isJsonRecord(first)) return null;
  const code = toStr(first.code ?? first["error code"]);
  const message = toStr(first.error ?? first.message);
  if (!code && !message) return null;
  return { code: code || "unknown", message: message || "api error" };
}

function parseXmlError(xml: string): { code: string; message: string } | null {
  const match = /<error\b([^>]*)>([\s\S]*?)<\/error>/i.exec(xml);
  if (!match) return null;
  const codeMatch = /code="([^"]*)"/i.exec(match[1] ?? "");
  return { code: codeMatch?.[1]?.trim() || "unknown", message: (match[2] ?? "").trim() || "api error" };
}

function parseTrillionPayload(
  rawText: string,
  label: string,
): { rows: Record<string, unknown>[]; error: { code: string; message: string } | null } {
  const trimmed = rawText.trim();
  if (!trimmed) return { rows: [], error: null };
  if (trimmed.startsWith("<")) {
    const xmlErr = parseXmlError(trimmed);
    if (xmlErr) return { rows: [], error: xmlErr };
    return { rows: parseXmlAttributeResults(trimmed), error: null };
  }
  const parsed = parseJsonBody(trimmed, label);
  const apiErr = extractTrillionApiError(parsed);
  if (apiErr) return { rows: [], error: apiErr };
  const rows = extractArrayRows(parsed, ["results", "data", "rows", "items", "report", "stats"]);
  return { rows: rows.map(lowercaseKeys), error: null };
}

function extractPendingReportId(rows: Record<string, unknown>[]): string | null {
  if (rows.length === 0) return null;
  const first = rows[0]!;
  const reportId = toStr(first.report_id);
  if (!reportId || !/^\d{1,20}$/.test(reportId)) return null;
  const status = toStr(first.status).toLowerCase();
  const hasData = DATA_KEYS.some((key) => key in first);
  return status === "processing" || !hasData ? reportId : null;
}

function parseTrillionXmlBalance(trimmed: string): { balance: number; currency?: string } | null {
  const xmlErr = parseXmlError(trimmed);
  if (xmlErr) throw new Error(`trillion balance error (${xmlErr.code})`);
  const first = parseXmlAttributeResults(trimmed)[0];
  if (!first || first.balance === undefined) return null;
  return { balance: toNum(first.balance), currency: first.currency };
}

function resolveBalanceSource(parsed: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(parsed.results) && isJsonRecord(parsed.results[0])) return parsed.results[0];
  if (isJsonRecord(parsed.data)) return parsed.data;
  return parsed;
}

function parseTrillionJsonBalance(trimmed: string): { balance: number; currency?: string } | null {
  const parsed = parseJsonBody(trimmed, "trillion balance");
  const apiErr = extractTrillionApiError(parsed);
  if (apiErr) throw new Error(`trillion balance error (${apiErr.code})`);
  if (!isJsonRecord(parsed)) return null;
  const source = resolveBalanceSource(parsed);
  const raw = source.balance ?? parsed.balance ?? parsed.amount;
  if (raw === undefined || raw === null) return null;
  const currency = toStr(source.currency ?? parsed.currency) || undefined;
  return { balance: toNum(raw), currency };
}

function parseTrillionBalance(rawText: string): { balance: number; currency?: string } | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  return trimmed.startsWith("<") ? parseTrillionXmlBalance(trimmed) : parseTrillionJsonBalance(trimmed);
}

function appendNormalizedRows(
  rows: Record<string, unknown>[],
  fallbackDate: string,
  currency: string,
  maxRows: number,
  out: SourceCostRecord[],
): void {
  for (const row of rows) {
    if (out.length >= maxRows) break;
    const rec = normalizeCostRow(row, TRILLION_FIELDS, fallbackDate, currency);
    if (rec) out.push(rec);
  }
}

async function callTrillionApi(
  base: string,
  token: string,
  params: Record<string, string | number>,
  ctx: SourceFetchContext,
  label: string,
): Promise<{ status: number; body: string }> {
  const url = `${base}?${buildQuery(params)}`;
  const timeoutMs = ctx.requestTimeoutMs ?? ADAPTER_REQUEST_TIMEOUT_MS;
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt += 1) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const res = await Promise.race([
        ctx.fetch(url, {
          method: "GET",
          headers: { authorization: `Bearer ${token}`, accept: "application/json, application/xml" },
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`${label} request timed out after ${timeoutMs}ms`)), timeoutMs);
        }),
      ]);
      const body = await res.text();
      // Trillion 421（同类报表生成中）允许原样交给轮询退避，不作为硬失败直接中断。
      if (res.ok || res.status === 421) return { status: res.status, body };
      if ((res.status === 429 || res.status >= 500) && attempt < 2) {
        await sleep(250 * 2 ** attempt);
        continue;
      }
      throw new AdapterHttpError(label, res.status);
    } catch (e) {
      if (e instanceof AdapterHttpError || (e instanceof Error && e.message.startsWith(label))) throw e;
      const detail = e instanceof Error ? redactTransportError(e.message) : "network error";
      throw new Error(`${label} request failed: ${detail}`, { cause: e });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

async function paginateTrillionPages(
  base: string,
  token: string,
  baseParams: Record<string, string | number>,
  initialCount: number,
  ctx: SourceFetchContext,
  fallbackDate: string,
  currency: string,
  out: SourceCostRecord[],
  label: string,
): Promise<void> {
  let lastCount = initialCount;
  for (let page = 2; page <= ADAPTER_MAX_PAGES && out.length < ctx.maxRows && lastCount >= PAGE_LIMIT; page += 1) {
    const offset = (page - 1) * PAGE_LIMIT;
    const res = await callTrillionApi(base, token, { ...baseParams, limit: PAGE_LIMIT, offset }, ctx, label);
    const parsed = parseTrillionPayload(res.body, label);
    if (parsed.error) throw new Error(`${label} error (${parsed.error.code})`);
    if (parsed.rows.length === 0) break;
    appendNormalizedRows(parsed.rows, fallbackDate, currency, ctx.maxRows, out);
    lastCount = parsed.rows.length;
  }
}

async function pollTrillionReport(
  base: string,
  token: string,
  reportId: string,
  ctx: SourceFetchContext,
  fallbackDate: string,
  currency: string,
  out: SourceCostRecord[],
): Promise<void> {
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let emptyPolls = 0;
  for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt += 1) {
    if (attempt > 0) await sleep(DEFAULT_POLL_DELAY_MS);
    const res = await callTrillionApi(
      base,
      token,
      { mode: "report_status", report_id: reportId, type: "json", limit: PAGE_LIMIT, offset: 0 },
      ctx,
      "trillion report_status",
    );
    const parsed = parseTrillionPayload(res.body, "trillion report_status");
    if (res.status === 421 || parsed.error?.code === REPORT_BUSY_CODE) continue;
    if (parsed.error) throw new Error(`trillion report_status error (${parsed.error.code})`);
    if (extractPendingReportId(parsed.rows)) continue;
    if (parsed.rows.length === 0) {
      emptyPolls += 1;
      if (emptyPolls >= 2) return;
      continue;
    }
    appendNormalizedRows(parsed.rows, fallbackDate, currency, ctx.maxRows, out);
    await paginateTrillionPages(
      base,
      token,
      { mode: "report_status", report_id: reportId, type: "json" },
      parsed.rows.length,
      ctx,
      fallbackDate,
      currency,
      out,
      "trillion report_status",
    );
    return;
  }
  throw new Error(`trillion async report timed out while processing (report_id=${reportId})`);
}

export function createTrillionConnector(): TrafficSourceConnector {
  return {
    kind: "trillion",
    capabilities: new Set(["cost", "balance"]),

    async fetchCosts(
      cfg: TrafficSourceConnectorConfig,
      ctx: SourceFetchContext,
      range: CostSyncRange,
    ): Promise<SourceCostRecord[]> {
      const safeRange = assertIsoDateRange(range);
      const token = ctx.resolveSecret(cfg.secretRef || "TRILLION_API_KEY");
      if (!token) throw new Error("trillion secret not configured");
      const base = (cfg.baseUrl || DEFAULT_TRILLION_BASE).replace(/\/$/, "");
      const reportParams = {
        mode: "report",
        groupby: "day_keyword",
        from_date: safeRange.from,
        to_date: safeRange.to,
        type: "json",
      };
      const res = await callTrillionApi(
        base,
        token,
        { ...reportParams, limit: PAGE_LIMIT, offset: 0 },
        ctx,
        "trillion report",
      );
      const parsed = parseTrillionPayload(res.body, "trillion report");
      if (res.status === 421 || parsed.error?.code === REPORT_BUSY_CODE) {
        throw new Error("trillion report busy (code 421): another report is already in progress");
      }
      if (parsed.error) {
        if (parsed.error.code === "300" || parsed.error.code === "301") {
          throw new Error(`trillion report authentication failed (code ${parsed.error.code})`);
        }
        throw new Error(`trillion report error (${parsed.error.code})`);
      }
      const currency = (cfg.currency || "USD").toUpperCase();
      const out: SourceCostRecord[] = [];
      const pendingId = extractPendingReportId(parsed.rows);
      if (pendingId) {
        await pollTrillionReport(base, token, pendingId, ctx, safeRange.from, currency, out);
        return out;
      }
      appendNormalizedRows(parsed.rows, safeRange.from, currency, ctx.maxRows, out);
      await paginateTrillionPages(
        base,
        token,
        reportParams,
        parsed.rows.length,
        ctx,
        safeRange.from,
        currency,
        out,
        "trillion report",
      );
      return out;
    },

    async fetchBalance(cfg: TrafficSourceConnectorConfig, ctx: SourceFetchContext): Promise<SourceBalance | null> {
      const token = ctx.resolveSecret(cfg.secretRef || "TRILLION_API_KEY");
      if (!token) throw new Error("trillion secret not configured");
      const base = (cfg.baseUrl || DEFAULT_TRILLION_BASE).replace(/\/$/, "");
      const res = await callTrillionApi(base, token, { mode: "get_balance", type: "json" }, ctx, "trillion balance");
      const parsed = parseTrillionBalance(res.body);
      if (!parsed) return null;
      return {
        balance: parsed.balance,
        currency: (parsed.currency || cfg.currency || "USD").toUpperCase(),
        asOf: new Date().toISOString(),
      };
    },
  };
}
