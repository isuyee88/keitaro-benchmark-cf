import type {
  ClickAttributionCapture,
  ClickAttributionLookup,
  ClickAttributionV1,
} from "../../shared/click-attribution";
import {
  CLICK_CONTEXT_MAX_BYTES,
  CLICK_CONTEXT_TTL_MS,
  type ClickContext,
  type ClickContextCapture,
  type ClickContextLookup,
  type ContextProjectionOmission,
  type ContextValue,
} from "../../shared/click-context";
import type { Env } from "../types";
import { sha256HexText } from "./crypto-primitives";

const encoder = new TextEncoder();
export function stableContextJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(stableContextJson).join(",") + "]";
  if (value !== null && typeof value === "object")
    return (
      "{" +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => JSON.stringify(k) + ":" + stableContextJson(v))
        .join(",") +
      "}"
    );
  return JSON.stringify(value);
}
export async function contextHash(value: unknown): Promise<string> {
  return sha256HexText(stableContextJson(value));
}
// #304 影子证据 whitelist：仅允许 bot_reason 被保存为字符串数组（有界，防放大攻击）。
// 显式列举 key，绝不退化为「允许任意数组」；未知 key 传数组仍被拒绝。
const BOT_REASON_MAX_ITEMS = 32;
const BOT_REASON_MAX_ITEM_BYTES = 64;
function isBotReasonArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > BOT_REASON_MAX_ITEMS) return false;
  return value.every(
    (item) => typeof item === "string" && new TextEncoder().encode(item).byteLength <= BOT_REASON_MAX_ITEM_BYTES,
  );
}
function isIpReasonArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 8) return false;
  return value.every((item) => typeof item === "string" && new TextEncoder().encode(item).byteLength <= 128);
}
function values(value: Record<string, unknown>): Record<string, ContextValue> {
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, ContextValue] => {
      const [key, value] = entry;
      if (key === "__proto__" || key === "constructor") return false;
      if (typeof value === "string" || typeof value === "boolean") return true;
      if (typeof value === "number") return Number.isFinite(value);
      return (
        (key === "projectionOmissions" && Array.isArray(value) && value.every(isProjectionOmission)) ||
        (key === "bot_reason" && isBotReasonArray(value)) ||
        ((key === "ip_reason" || key === "ip_src") && isIpReasonArray(value))
      );
    }),
  );
}
function isProjectionOmission(value: unknown): value is ContextProjectionOmission {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.field === "string" && ["oversize", "serialization", "not_projected"].includes(String(item.reason));
}
export interface ClickContextInput {
  clickId: string;
  campaignIds: string[];
  capturedAt: string;
  network: Record<string, unknown>;
  client: Record<string, unknown>;
  dimensions: Record<string, unknown>;
  subIds: readonly string[];
  rawCf?: unknown;
}
export async function buildClickContext(input: ClickContextInput): Promise<ClickContext> {
  let rawCf: Record<string, unknown> | null = null;
  let rawCfStatus: ClickContext["rawCfStatus"] = "absent";
  if (input.rawCf && typeof input.rawCf === "object" && !Array.isArray(input.rawCf)) {
    try {
      const json = JSON.stringify(input.rawCf);
      if (json.length <= CLICK_CONTEXT_MAX_BYTES) {
        rawCf = JSON.parse(json);
        rawCfStatus = "captured";
      } else rawCfStatus = "oversize";
    } catch {
      rawCfStatus = "serialization_failed";
    }
  } else if (input.rawCf !== undefined && input.rawCf !== null) {
    rawCfStatus = "serialization_failed";
  }
  // Capture acknowledgement belongs to AE telemetry, not to the facts being acknowledged.
  const { clickContextStatus: transportStatus, ...client } = input.client;
  void transportStatus;
  const makeBody = (raw: Record<string, unknown> | null, status: ClickContext["rawCfStatus"]) => ({
    schemaVersion: 1 as const,
    clickId: input.clickId,
    campaignIds: [...new Set(input.campaignIds)].sort(),
    capturedAt: input.capturedAt,
    expiresAt: Date.parse(input.capturedAt) + CLICK_CONTEXT_TTL_MS,
    network: values({
      ...input.network,
      rawCfArchived: false,
      rawCfStored: status === "captured",
      rawCfStorage: status === "captured" ? "click_context_do" : "none",
      rawCfStatus: status,
    }),
    client: values(client),
    dimensions: values(input.dimensions),
    subIds: Array.from({ length: 10 }, (_, i) => input.subIds[i] ?? ""),
    rawCf: raw,
    rawCfStatus: status,
  });
  let body = makeBody(rawCf, rawCfStatus);
  let context = { ...body, payloadHash: await contextHash(body) };
  if (encoder.encode(JSON.stringify(context)).length > CLICK_CONTEXT_MAX_BYTES && rawCfStatus === "captured") {
    rawCf = null;
    rawCfStatus = "oversize";
    body = makeBody(rawCf, rawCfStatus);
    context = { ...body, payloadHash: await contextHash(body) };
  }
  if (encoder.encode(JSON.stringify(context)).length > CLICK_CONTEXT_MAX_BYTES)
    throw new Error("click context exceeds budget");
  return context;
}
export async function clickContextShardName(clickId: string): Promise<string> {
  return "click-context:v1:" + (await contextHash(clickId)).slice(0, 2);
}
interface ContextStub {
  putContext(context: ClickContext): Promise<ClickContextCapture>;
  getContext(clickId: string, campaignId: string): Promise<ClickContextLookup>;
}
async function contextStub(env: Pick<Env, "CLICK_CONTEXT_DO">, clickId: string): Promise<ContextStub> {
  const name = await clickContextShardName(clickId);
  return env.CLICK_CONTEXT_DO.get(env.CLICK_CONTEXT_DO.idFromName(name)) as unknown as ContextStub;
}
async function bounded<T>(operation: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error("context timeout")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
/** Ack only after durable storage confirmation. Timeout is uncertain; the original write may still complete. */
export async function captureClickContext(
  env: Pick<Env, "CLICK_CONTEXT_DO">,
  context: ClickContext,
): Promise<ClickContextCapture> {
  try {
    const stub = await contextStub(env, context.clickId);
    return await bounded(stub.putContext(context), 2000);
  } catch {
    return { status: "unavailable" };
  }
}
export async function readClickContext(
  env: Pick<Env, "CLICK_CONTEXT_DO">,
  clickId: string,
  campaignId: string,
): Promise<ClickContextLookup> {
  try {
    const stub = await contextStub(env, clickId);
    return await bounded(stub.getContext(clickId, campaignId), 1000);
  } catch {
    return { status: "unavailable" };
  }
}
/** Separate namespace from the entry context so attribution ids never mix with privacy facts. */
export async function attributionShardName(clickId: string): Promise<string> {
  return "click-attr:v1:" + (await contextHash(clickId)).slice(0, 2);
}
async function legacyAttributionShardName(clickId: string): Promise<string> {
  return "click-attr:v1:" + (await contextHash(clickId)).slice(0, 4);
}
export interface AttributionStub {
  putAttribution(record: ClickAttributionV1): Promise<ClickAttributionCapture>;
  getAttribution(clickId: string): Promise<ClickAttributionLookup>;
}
async function attributionStub(
  env: Pick<Env, "CLICK_CONTEXT_DO">,
  clickId: string,
  shardName?: string,
): Promise<AttributionStub> {
  const name = shardName ?? (await attributionShardName(clickId));
  return env.CLICK_CONTEXT_DO.get(env.CLICK_CONTEXT_DO.idFromName(name)) as unknown as AttributionStub;
}
/** Resolve the shard before responding; null maps lookup failures to a best-effort miss. */
export async function acquireClickAttributionStub(
  env: Pick<Env, "CLICK_CONTEXT_DO">,
  clickId: string,
): Promise<AttributionStub | null> {
  try {
    return await attributionStub(env, clickId);
  } catch {
    return null;
  }
}
/**
 * Best-effort write on an already resolved shard; never rejects.
 * Uses 256 warm shards (`click-attr:v1:<2-hex>`) to avoid cold-start DO spikes while callers on
 * the 302 path schedule this through `executionCtx.waitUntil`, so the ceiling never delays a click.
 */
export async function writeClickAttribution(
  stub: AttributionStub | null,
  record: ClickAttributionV1,
): Promise<ClickAttributionCapture | "unavailable"> {
  if (!stub) return "unavailable";
  try {
    return await bounded(stub.putAttribution(record), 5000);
  } catch {
    return "unavailable";
  }
}
/**
 * Read timeout (ms) for postback/attribution DO lookups.
 * Raised from 1000ms to 3000ms so burst postbacks serialized on a single warm shard
 * do not abort prematurely with HTTP 503.
 */
export const CLICK_ATTRIBUTION_READ_TIMEOUT_MS = 3000;

export async function getClickAttribution(
  env: Pick<Env, "CLICK_CONTEXT_DO">,
  clickId: string,
  timeoutMs: number = CLICK_ATTRIBUTION_READ_TIMEOUT_MS,
): Promise<ClickAttributionLookup | { status: "unavailable" }> {
  try {
    const primary = await bounded((await attributionStub(env, clickId)).getAttribution(clickId), timeoutMs);
    if (primary.status !== "expired") return primary;
    // Transition fallback: check legacy 4-hex shard for in-flight clicks written prior to 256-shard convergence.
    const legacyName = await legacyAttributionShardName(clickId);
    const legacy = await bounded((await attributionStub(env, clickId, legacyName)).getAttribution(clickId), timeoutMs);
    return legacy.status !== "expired" ? legacy : primary;
  } catch {
    return { status: "unavailable" };
  }
}
