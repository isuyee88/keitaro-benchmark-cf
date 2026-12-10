// fx-rates.ts —— 多币种汇率表读取、缓存与安全换算（#1188 F3）。
// 约束：
// - D1 只走 src/infra/db/（queryAll / executeBatch / prepareStmt）
// - KV 只走 src/infra/cache/（readThroughKvJson / writeThroughKvJson / deleteKvKey）
// - 缺失汇率显式返回 { ok: false, missing: true }，绝不静默按 1:1 混算
// - 金额允许负值（rejected 退款扣回对冲）
import type { D1Database } from "@cloudflare/workers-types";
import { executeBatch, prepareStmt, queryAll } from "../infra/db";
import { deleteKvKey, readThroughKvJson, writeThroughKvJson, type KvLike } from "../infra/cache";
import type { Env } from "../types";

export interface FxRateRow {
  baseCurrency: string;
  quoteCurrency: string;
  rate: number;
  source: string;
  updatedAt: string;
}

export interface FxRateInput {
  baseCurrency: string;
  quoteCurrency: string;
  rate: number;
  source?: string;
}

export type FxRateMap = Record<string, number>;

export type ConvertAmountResult = { ok: true; amount: number; rate: number } | { ok: false; missing: true };

const FX_CACHE_TTL_SEC = 300;
const FX_L0_TTL_MS = 30_000;

let fxL0: { envKey: string; expiresAt: number; rows: FxRateRow[]; rates: FxRateMap } | null = null;

export function resetFxRatesCache(): void {
  fxL0 = null;
}

export function fxCacheKey(envName = "production"): string {
  return `fx:rates:v1:${envName}`;
}

export function normalizeCurrencyCode(code: string | null | undefined): string {
  return (code ?? "").trim().toUpperCase();
}

export function fxPairKey(baseCurrency: string, quoteCurrency: string): string {
  return `${normalizeCurrencyCode(baseCurrency)}->${normalizeCurrencyCode(quoteCurrency)}`;
}

export function parseEnvFxRates(raw: string | undefined): FxRateMap {
  if (!raw || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: FxRateMap = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      const rate = Number(v);
      if (!Number.isFinite(rate) || rate <= 0) continue;
      const m = /^([A-Za-z]{3})\s*(?:->|:|\/)\s*([A-Za-z]{3})$/.exec(k.trim());
      if (m) out[fxPairKey(m[1], m[2])] = rate;
    }
    return out;
  } catch {
    return {};
  }
}

export function rowsToRateMap(rows: FxRateRow[]): FxRateMap {
  const out: FxRateMap = {};
  for (const row of rows) {
    if (Number.isFinite(row.rate) && row.rate > 0) {
      out[fxPairKey(row.baseCurrency, row.quoteCurrency)] = row.rate;
    }
  }
  return out;
}

export function lookupRate(fromCurrency: string, toCurrency: string, rates: FxRateMap): number | null {
  const from = normalizeCurrencyCode(fromCurrency);
  const to = normalizeCurrencyCode(toCurrency);
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) return null;
  if (from === to) return 1;
  const direct = rates[fxPairKey(from, to)];
  if (Number.isFinite(direct) && direct > 0) return direct;
  const inverse = rates[fxPairKey(to, from)];
  if (Number.isFinite(inverse) && inverse > 0) return 1 / inverse;
  return null;
}

/**
 * 金额币种换算：
 * - 支持正数、0 与负值（rejected 扣回）
 * - 同币种直接返回 rate = 1
 * - 缺失汇率返回 { ok: false, missing: true }，绝不静默混算
 */
export function convertAmount(
  amount: number,
  fromCurrency: string,
  toCurrency: string,
  rates: FxRateMap,
): ConvertAmountResult {
  if (!Number.isFinite(amount)) return { ok: false, missing: true };
  const rate = lookupRate(fromCurrency, toCurrency, rates);
  if (rate === null) return { ok: false, missing: true };
  if (rate === 1) return { ok: true, amount, rate: 1 };
  const converted = Math.round((amount * rate + Number.EPSILON * Math.sign(amount * rate)) * 1e6) / 1e6;
  return { ok: true, amount: Object.is(converted, -0) ? 0 : converted, rate };
}

export async function readFxRateRows(db: D1Database): Promise<FxRateRow[]> {
  try {
    const rows = await queryAll<{
      base_currency: string;
      quote_currency: string;
      rate: number;
      source: string;
      updated_at: string;
    }>(
      db,
      "SELECT base_currency, quote_currency, rate, source, updated_at FROM fx_rates ORDER BY base_currency, quote_currency",
    );
    return rows
      .filter((r) => Number.isFinite(Number(r.rate)) && Number(r.rate) > 0)
      .map((r) => ({
        baseCurrency: normalizeCurrencyCode(r.base_currency),
        quoteCurrency: normalizeCurrencyCode(r.quote_currency),
        rate: Number(r.rate),
        source: String(r.source || "manual"),
        updatedAt: String(r.updated_at || ""),
      }));
  } catch {
    return [];
  }
}

export async function loadFxRates(
  env: Pick<Env, "DB"> & Partial<Pick<Env, "DOMAIN_CONFIG_CACHE" | "ENVIRONMENT" | "FX_RATES_JSON">>,
): Promise<{ rows: FxRateRow[]; rates: FxRateMap }> {
  const envName = env.ENVIRONMENT || "production";
  const now = Date.now();
  const rawKv = env.DOMAIN_CONFIG_CACHE as KvLike | undefined;
  const kv = rawKv && typeof rawKv.get === "function" && typeof rawKv.put === "function" ? rawKv : undefined;
  let rows: FxRateRow[];
  if (kv && fxL0 && fxL0.envKey === envName && fxL0.expiresAt > now) {
    rows = fxL0.rows;
  } else {
    rows = await readThroughKvJson<FxRateRow[]>(kv, fxCacheKey(envName), FX_CACHE_TTL_SEC, () =>
      readFxRateRows(env.DB),
    );
    if (kv) {
      fxL0 = { envKey: envName, expiresAt: now + FX_L0_TTL_MS, rows, rates: rowsToRateMap(rows) };
    }
  }
  const envOverrides = parseEnvFxRates(env.FX_RATES_JSON);
  const rates: FxRateMap = { ...rowsToRateMap(rows), ...envOverrides };
  return { rows, rates };
}

export async function upsertFxRates(
  db: D1Database,
  entries: FxRateInput[],
  kv?: KvLike | null,
  envName = "production",
): Promise<FxRateRow[]> {
  if (entries.length > 0) {
    const stmts = entries.map((item) =>
      prepareStmt(
        db,
        `INSERT INTO fx_rates (base_currency, quote_currency, rate, source, updated_at)
         VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
         ON CONFLICT(base_currency, quote_currency) DO UPDATE SET
           rate = excluded.rate,
           source = excluded.source,
           updated_at = excluded.updated_at`,
        [
          normalizeCurrencyCode(item.baseCurrency),
          normalizeCurrencyCode(item.quoteCurrency),
          item.rate,
          (item.source || "manual").trim().slice(0, 32) || "manual",
        ],
      ),
    );
    await executeBatch(db, stmts);
  }
  const rows = await readFxRateRows(db);
  const key = fxCacheKey(envName);
  fxL0 = { envKey: envName, expiresAt: Date.now() + FX_L0_TTL_MS, rows, rates: rowsToRateMap(rows) };
  if (kv) {
    await writeThroughKvJson(kv, key, rows, FX_CACHE_TTL_SEC);
  }
  return rows;
}

export async function invalidateFxRatesCache(kv?: KvLike | null, envName = "production"): Promise<void> {
  fxL0 = null;
  if (kv) await deleteKvKey(kv, fxCacheKey(envName));
}
