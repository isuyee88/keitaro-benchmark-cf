/**
 * Inbound postback body/query parsing, alias resolution, date normalization, and field validation.
 *
 * @module routes/postback/input
 */

import type { Context } from "hono";

import { hasControlChar } from "../../lib/control-chars";
import {
  normalizeCurrency,
  normalizeCurrencyOptional,
  normalizeUnique,
  parseMoneyOptional,
} from "../../lib/conversion-input";
import { sha256Hex } from "../../lib/network-postback-key";
import { normalizePostbackStatus } from "../../lib/postback-status";
import type { Env } from "../../types";
import type {
  ParsedPostbackInput,
  PostbackBody,
  PostbackEntityRef,
  PostbackNormalizedStatus,
  PostbackResponders,
  PostbackRuntimeSettings,
} from "./types";

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function firstAliasValue(params: URLSearchParams, aliases: string[]): string | undefined {
  for (const alias of aliases) {
    const value = params.get(alias)?.trim();
    if (value) return value;
  }
  return undefined;
}

function normalizedBody(
  raw: unknown,
  params: URLSearchParams,
  aliases: Record<string, string[]>,
): PostbackBody & { hasExplicitEmptyTid?: boolean } {
  const input = asRecord(raw);
  const field = (name: string, queryNames: string[] = []): unknown => {
    if (input[name] !== undefined && input[name] !== null && input[name] !== "") return input[name];
    return firstAliasValue(params, [name, ...queryNames]);
  };
  const rawTidKeys = ["conversionId", "conversion_id", ...(aliases.tid ?? [])];
  const hasExplicitEmptyTid =
    (typeof input.conversionId === "string" && input.conversionId.trim() === "") ||
    rawTidKeys.some((k) => {
      const v = params.get(k);
      return v !== null && v.trim() === "";
    });
  return {
    clickId: field("clickId", ["click_id", ...(aliases.subid ?? [])]) as string | undefined,
    conversionId: field("conversionId", ["conversion_id", ...(aliases.tid ?? [])]) as string | undefined,
    hasExplicitEmptyTid,
    status: field("status", aliases.status ?? []) as string | undefined,
    conversionType: field("conversionType", ["conversion_type"]) as string | undefined,
    revenue: field("revenue") as string | number | undefined,
    payout: field("payout", aliases.payout ?? []) as string | number | undefined,
    cost: field("cost") as number | string | undefined,
    currency: field("currency") as string | undefined,
    isUnique: input.isUnique as boolean | undefined,
    offerId: input.offerId as string | undefined,
    flowId: input.flowId as string | undefined,
    landingId: input.landingId as string | undefined,
    sourceId: input.sourceId as string | undefined,
    campaignId: input.campaignId as string | undefined,
    createdAt: field("createdAt", ["created_at", ...(aliases.date ?? [])]) as string | undefined,
  };
}

/** Normalizes compact `YYYYMMDD` or ISO-like conversion timestamps into UTC ISO8601 strings. */
export function normalizeConversionDate(value: unknown): string | null | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string") return null;
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (compact) {
    const year = Number(compact[1]);
    const month = Number(compact[2]);
    const day = Number(compact[3]);
    const calendarDate = new Date(Date.UTC(year, month - 1, day));
    if (
      calendarDate.getUTCFullYear() !== year ||
      calendarDate.getUTCMonth() !== month - 1 ||
      calendarDate.getUTCDate() !== day
    )
      return null;
    return calendarDate.toISOString();
  }
  if (
    value.length > 64 ||
    !/^\d{4}-\d{2}-\d{2}(?:[T ](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(value)
  ) {
    return null;
  }
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const calendarDate = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarDate.getUTCFullYear() !== year ||
    calendarDate.getUTCMonth() !== month - 1 ||
    calendarDate.getUTCDate() !== day
  ) {
    return null;
  }
  const hasTimezone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const date = new Date(hasTimezone ? value : `${value}Z`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

async function readRawPostbackRequest(
  c: Context<{ Bindings: Env }>,
  method: string,
  requestUrl: URL,
): Promise<{ rawBody: unknown; params: URLSearchParams }> {
  const queryParams = new URLSearchParams(requestUrl.search);
  let rawBody: unknown;
  let params = queryParams;
  if (method !== "GET") {
    try {
      const contentType = (c.req.header("content-type") ?? "").toLowerCase();
      const text = (await c.req.text()).trim();
      if (text.length > 0) {
        if (contentType.includes("application/json")) {
          try {
            rawBody = JSON.parse(text);
          } catch {
            rawBody = undefined;
          }
        } else if (contentType.includes("application/x-www-form-urlencoded")) {
          params = new URLSearchParams(text);
          for (const [key, value] of queryParams) params.append(key, value);
        } else {
          try {
            rawBody = JSON.parse(text);
          } catch {
            params = new URLSearchParams(text);
            for (const [key, value] of queryParams) params.append(key, value);
          }
        }
      }
    } catch {
      /* 读取失败时继续使用 query 参数，不阻断联盟 URL 校验。 */
    }
  }
  if (rawBody !== undefined && (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody))) {
    rawBody = undefined;
  }
  return { rawBody, params };
}

function sanitizeAttributionFields(body: PostbackBody): void {
  const attributionFields = ["campaignId", "offerId", "flowId", "landingId", "sourceId"] as const;
  const record = body as unknown as Record<string, unknown>;
  for (const key of attributionFields) {
    const raw = record[key];
    if (raw === undefined) continue;
    const value =
      typeof raw === "string" ? raw.trim() : typeof raw === "number" && Number.isFinite(raw) ? String(raw) : "";
    if (!value || value.length > 128 || hasControlChar(value)) delete record[key];
    else record[key] = value;
  }
}

function resolvePostbackStatus(
  rawStatusInput: string | undefined,
  params: URLSearchParams,
  conversionTypes: PostbackRuntimeSettings["conversionTypes"],
): PostbackNormalizedStatus {
  const statusResult = normalizePostbackStatus(rawStatusInput, params, conversionTypes);
  if (statusResult.ok) return statusResult;
  const rawStatus = typeof rawStatusInput === "string" ? rawStatusInput.trim() : undefined;
  return {
    ok: true,
    status: rawStatus || undefined,
    statusRaw: rawStatus || undefined,
    recognized: false,
  };
}

async function normalizeConversionIdField(rawTid: unknown): Promise<string> {
  if (typeof rawTid !== "string" || rawTid.trim().length === 0) return "";
  const trimmed = rawTid.trim();
  return trimmed.length > 512 ? `tid:${(await sha256Hex(trimmed)).slice(0, 64)}` : trimmed;
}

function buildParsedPostbackData(
  body: PostbackBody,
  normalizedStatus: PostbackNormalizedStatus,
  runtime: PostbackRuntimeSettings,
  money: {
    revenueInput: ReturnType<typeof parseMoneyOptional>;
    payoutInput: ReturnType<typeof parseMoneyOptional>;
    costInput: ReturnType<typeof parseMoneyOptional>;
  },
): ParsedPostbackInput {
  const currencyInput = normalizeCurrencyOptional(body.currency);
  const defaultCurrency = normalizeCurrency(runtime.main.currency) ?? "USD";
  const explicitCurrency = typeof currencyInput.value === "string" ? currencyInput.value : null;
  const normalizedUnique = normalizeUnique(body.isUnique);
  const isUniqueRaw: unknown = body.isUnique;
  const isUniqueBlank =
    isUniqueRaw === undefined || isUniqueRaw === null || (typeof isUniqueRaw === "string" && isUniqueRaw.trim() === "");

  return {
    body,
    normalizedStatus,
    createdAt: normalizeConversionDate(body.createdAt) ?? undefined,
    revenueInput: money.revenueInput,
    payoutInput: money.payoutInput,
    costInput: money.costInput,
    revenue: money.revenueInput.value ?? 0,
    payout: money.payoutInput.value ?? 0,
    cost: money.costInput.value ?? 0,
    explicitCurrency,
    defaultCurrency,
    currency: explicitCurrency ?? defaultCurrency,
    isUniquePresent: !isUniqueBlank && normalizedUnique !== null,
    isUnique: normalizedUnique === true,
  };
}

/** Parses inbound GET/POST query, JSON, form-urlencoded, or plain-text parameters and validates money/click fields. */
export async function parsePostbackInput(
  c: Context<{ Bindings: Env }>,
  method: string,
  requestUrl: URL,
  runtime: PostbackRuntimeSettings,
  authEntity: PostbackEntityRef | undefined,
  responders: PostbackResponders,
): Promise<{ ok: true; data: ParsedPostbackInput } | { ok: false; response: Response }> {
  const aliasConfig = runtime.postbackAliases as unknown as Record<string, string[]>;
  const { rawBody, params } = await readRawPostbackRequest(c, method, requestUrl);
  const body = normalizedBody(rawBody, params, aliasConfig);
  sanitizeAttributionFields(body);
  const normalizedStatus = resolvePostbackStatus(body.status, params, runtime.conversionTypes);

  if (typeof body.clickId !== "string" || body.clickId.length === 0 || body.clickId.length > 2048) {
    return {
      ok: false,
      response: await responders.rejectWith200(
        400,
        "missing clickId",
        "Missing or invalid Sub ID / clickId parameter; postback endpoint is reachable, conversion not recorded.",
        { conversion_id: body.conversionId ?? null, status_raw: normalizedStatus.statusRaw ?? null },
        authEntity,
      ),
    };
  }

  body.conversionId = await normalizeConversionIdField(body.conversionId);
  const revenueInput = parseMoneyOptional(body.revenue);
  const payoutInput = parseMoneyOptional(body.payout);
  const costInput = parseMoneyOptional(body.cost);
  if (revenueInput.value === null || payoutInput.value === null || costInput.value === null) {
    return {
      ok: false,
      response: await responders.rejectWith200(
        400,
        "revenue/payout/cost must be finite numbers within ±1e12",
        "revenue/payout/cost must be finite numbers within ±1e12.",
        { click_id: body.clickId.slice(0, 256), conversion_id: body.conversionId },
        authEntity,
      ),
    };
  }

  return {
    ok: true,
    data: buildParsedPostbackData(body, normalizedStatus, runtime, { revenueInput, payoutInput, costInput }),
  };
}
