/**
 * adapters/oddbytes.ts —— OddBytes SOAP v3 只读成本适配器（ReportsService.getDailyTargetsStats）。
 *
 * 线上契约（2026-12-29 实测 https://api.oddbytes.com/?v3=reports.wsdl）：
 * - 鉴权：仅需 1 个 API Key（`ODDBYTES_API_KEY`，SOAP Header `AuthenticateRequest/apiKey`），无需用户名/密码/accountId；
 * - 报表：POST `https://api.oddbytes.com/?v3=reports`，`SOAPAction: "https://api.oddbytes.com/?v3=reports#getDailyTargetsStats"`；
 * - 并发约束：官方要求同一账号报表请求严格串行，适配器按日串行拉取并封顶 MAX_ODDBYTES_DAYS=14 天；
 * - SOAP 1.1 Fault（通常返回 HTTP 500 + `<faultstring>`）立即报错、不重复重试消耗串行槽位；仅对 429/502/503/504 退避重试。
 */
import { normalizeCostRow, type RowFieldMapping } from "../normalize";
import { assertIsoDateRange, chunkDateRange } from "./date-range";
import { ADAPTER_REQUEST_TIMEOUT_MS, AdapterHttpError, redactTransportError } from "./http";
import type {
  CostSyncRange,
  SourceCostRecord,
  SourceFetchContext,
  TrafficSourceConnector,
  TrafficSourceConnectorConfig,
} from "../types";

const DEFAULT_ODDBYTES_REPORTS_URL = "https://api.oddbytes.com/?v3=reports";
const REPORTS_NS = "https://api.oddbytes.com/?v3=reports";
const SOAP_ACTION_DAILY = `"${REPORTS_NS}#getDailyTargetsStats"`;
const MAX_ODDBYTES_DAYS = 14;
const MAX_TRANSIENT_RETRIES = 2;

const ODDBYTES_FIELDS: RowFieldMapping = {
  campaignId: ["campaignId", "campaign_id"],
  date: ["date"],
  clicks: ["clicks"],
  impressions: ["impressions"],
  conversions: ["conversions"],
  spend: ["cost", "spend"],
  zoneId: ["targetId", "target_id"],
};

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function buildDailyStatsSoapEnvelope(apiKey: string, isoDate: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/" xmlns:tns="${REPORTS_NS}">` +
    `<soap:Header><tns:AuthenticateRequest><apiKey>${escapeXml(apiKey)}</apiKey></tns:AuthenticateRequest></soap:Header>` +
    `<soap:Body><tns:getDailyTargetsStats><parameters><date>${escapeXml(isoDate)}</date></parameters></tns:getDailyTargetsStats></soap:Body>` +
    `</soap:Envelope>`
  );
}

function extractSoapFault(xml: string): string | null {
  const match = /<(?:[\w.-]+:)?faultstring\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?faultstring>/i.exec(xml);
  if (!match) return null;
  return (
    decodeXmlEntities(match[1] ?? "")
      .trim()
      .slice(0, 160) || "request rejected"
  );
}

/** 解析 OddBytes SOAP `getDailyTargetsStatsResponse` XML 为字段字典数组；遇到 SOAP Fault 抛脱敏异常。 */
export function parseOddBytesDailyStatsXml(xml: string, isoDate: string): Record<string, string>[] {
  const trimmed = xml.trim();
  if (!trimmed) return [];
  const fault = extractSoapFault(trimmed);
  if (fault) throw new Error(`oddbytes SOAP fault: ${fault}`);
  const rows: Record<string, string>[] = [];
  const itemPattern = /<(?:[\w.-]+:)?item\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?item>/gi;
  const fieldPattern = /<(?:[\w.-]+:)?([A-Za-z][A-Za-z0-9_]*)\b[^>]*>([^<]*)<\/(?:[\w.-]+:)?\1>/g;
  for (const itemMatch of trimmed.matchAll(itemPattern)) {
    const obj: Record<string, string> = { date: isoDate };
    let fieldCount = 0;
    for (const f of (itemMatch[1] ?? "").matchAll(fieldPattern)) {
      const name = f[1];
      const val = decodeXmlEntities(f[2] ?? "").trim();
      if (name && val !== "") {
        obj[name] = val;
        fieldCount += 1;
      }
    }
    if (fieldCount > 0) rows.push(obj);
  }
  return rows;
}

async function fetchSoapWithTimeout(
  ctx: SourceFetchContext,
  endpoint: string,
  envelope: string,
): Promise<{ ok: boolean; status: number; body: string }> {
  const timeoutMs = ctx.requestTimeoutMs ?? ADAPTER_REQUEST_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const res = await Promise.race([
      ctx.fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "text/xml; charset=utf-8",
          soapaction: SOAP_ACTION_DAILY,
          accept: "text/xml, application/xml",
        },
        body: envelope,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`oddbytes report request timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
    return { ok: res.ok, status: res.status, body: await res.text() };
  } catch (e) {
    if (e instanceof Error && e.message.startsWith("oddbytes report")) throw e;
    const detail = e instanceof Error ? redactTransportError(e.message) : "network error";
    throw new Error(`oddbytes report request failed: ${detail}`, { cause: e });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function postOddBytesSoap(ctx: SourceFetchContext, endpoint: string, envelope: string): Promise<string> {
  const sleep = ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let attempt = 0; ; attempt += 1) {
    const res = await fetchSoapWithTimeout(ctx, endpoint, envelope);
    const fault = extractSoapFault(res.body);
    // SOAP 1.1 Fault 常伴随 HTTP 500：立即上抛明确错误，绝不重复轰炸串行接口。
    if (fault) throw new Error(`oddbytes SOAP fault: ${fault}`);
    if (res.ok) return res.body;
    const isTransient = res.status === 429 || res.status === 502 || res.status === 503 || res.status === 504;
    if (isTransient && attempt < MAX_TRANSIENT_RETRIES) {
      await sleep(250 * 2 ** attempt);
      continue;
    }
    throw new AdapterHttpError("oddbytes report", res.status);
  }
}

export function createOddBytesConnector(): TrafficSourceConnector {
  return {
    kind: "oddbytes",
    capabilities: new Set(["cost"]),

    async fetchCosts(
      cfg: TrafficSourceConnectorConfig,
      ctx: SourceFetchContext,
      range: CostSyncRange,
    ): Promise<SourceCostRecord[]> {
      const safeRange = assertIsoDateRange(range);
      const apiKey = ctx.resolveSecret(cfg.secretRef || "ODDBYTES_API_KEY");
      if (!apiKey) throw new Error("oddbytes API key not configured");

      const endpoint = (cfg.baseUrl || DEFAULT_ODDBYTES_REPORTS_URL).trim();
      const currency = (cfg.currency || "USD").toUpperCase();
      const days = chunkDateRange(safeRange, 1).slice(0, MAX_ODDBYTES_DAYS);
      const out: SourceCostRecord[] = [];

      // OddBytes SOAP Reports 严格要求单账号串行请求，禁止 Promise.all 并发。
      for (const day of days) {
        if (out.length >= ctx.maxRows) break;
        const body = await postOddBytesSoap(ctx, endpoint, buildDailyStatsSoapEnvelope(apiKey, day.from));
        for (const row of parseOddBytesDailyStatsXml(body, day.from)) {
          const rec = normalizeCostRow(row, ODDBYTES_FIELDS, day.from, currency);
          if (!rec) continue;
          out.push(rec);
          if (out.length >= ctx.maxRows) break;
        }
      }
      return out;
    },
  };
}
