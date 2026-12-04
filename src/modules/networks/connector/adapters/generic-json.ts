/**
 * connector/adapters/generic-json.ts —— 通用 REST JSON 连接器（支持 offers / conversions / balance）。
 */
import type {
  ConnectorBalance,
  ConnectorConfig,
  ConnectorConversion,
  ConnectorOffer,
  FetchContext,
  NetworkConnector,
  TimeRange,
} from "../types";
import { num, pick } from "../csv";
import { mapConversion, mapOffer, withRange } from "./row-mapper";

const ENVELOPE_ARRAY_KEYS = ["items", "data", "offers", "conversions", "rows", "results"] as const;

function readPath(root: unknown, dotPath: string): unknown {
  let cur: unknown = root;
  for (const part of dotPath.split(".")) {
    if (!part || !cur || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function extractArray(payload: unknown, itemsPath?: string): unknown[] {
  if (itemsPath) {
    const targeted = readPath(payload, itemsPath);
    return Array.isArray(targeted) ? targeted : [];
  }
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const rec = payload as Record<string, unknown>;
  for (const key of ENVELOPE_ARRAY_KEYS) {
    const candidate = rec[key];
    if (Array.isArray(candidate)) return candidate;
    if (candidate && typeof candidate === "object" && Array.isArray((candidate as Record<string, unknown>).items)) {
      return (candidate as Record<string, unknown>).items as unknown[];
    }
  }
  return [];
}

function toStringRecord(item: unknown): Record<string, string> | null {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      out[k] = String(v);
    }
  }
  return out;
}

async function fetchJson(url: string, ctx: FetchContext): Promise<unknown> {
  const res = await ctx.fetch(url);
  if (!res.ok) throw new Error(`connector fetch failed: HTTP ${res.status}`);
  return JSON.parse(await res.text()) as unknown;
}

function parseBalance(payload: unknown): ConnectorBalance | null {
  const candidate =
    payload && typeof payload === "object" && !Array.isArray(payload) ? (payload as Record<string, unknown>) : null;
  if (!candidate) return null;
  const target =
    candidate.data && typeof candidate.data === "object" && !Array.isArray(candidate.data)
      ? (candidate.data as Record<string, unknown>)
      : candidate;
  const flat = toStringRecord(target);
  if (!flat) return null;
  const amount = num(pick(flat, "balance", "amount", "available", "confirmed_balance"));
  if (amount === undefined) return null;
  const currency = pick(flat, "currency", "curr").toUpperCase() || undefined;
  const updatedAt = pick(flat, "updated_at", "updatedAt", "as_of", "timestamp") || undefined;
  return {
    balance: amount,
    ...(currency ? { currency } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  };
}

export function createGenericJsonConnector(): NetworkConnector {
  return {
    kind: "generic_json",
    capabilities: new Set(["offers", "conversions", "balance"] as const),
    async listOffers(cfg: ConnectorConfig, ctx: FetchContext): Promise<ConnectorOffer[]> {
      if (!cfg.offersUrl) return [];
      const payload = await fetchJson(cfg.offersUrl, ctx);
      return extractArray(payload, cfg.itemsPath)
        .slice(0, ctx.maxRows)
        .map(toStringRecord)
        .filter((r): r is Record<string, string> => r !== null)
        .map(mapOffer)
        .filter((o): o is ConnectorOffer => o !== null);
    },
    async listConversions(cfg: ConnectorConfig, ctx: FetchContext, range: TimeRange): Promise<ConnectorConversion[]> {
      if (!cfg.conversionsUrl) return [];
      const payload = await fetchJson(withRange(cfg.conversionsUrl, range), ctx);
      return extractArray(payload, cfg.itemsPath)
        .slice(0, ctx.maxRows)
        .map(toStringRecord)
        .filter((r): r is Record<string, string> => r !== null)
        .map(mapConversion)
        .filter((c): c is ConnectorConversion => c !== null);
    },
    async getBalance(cfg: ConnectorConfig, ctx: FetchContext): Promise<ConnectorBalance | null> {
      if (!cfg.balanceUrl) return null;
      return parseBalance(await fetchJson(cfg.balanceUrl, ctx));
    },
  };
}
