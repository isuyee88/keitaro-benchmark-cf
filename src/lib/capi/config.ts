/**
 * CAPI configuration schemas, D1 settings persistence, and secret-env helpers.
 *
 * @module lib/capi/config
 */

import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";

import type { Env } from "../../types";
import { executeSql, queryOne } from "../../infra/db";
import { mainSettingsSchema } from "../settings";
import type { CapiConfig, CapiPlatform, CapiPlatformConfig, CapiSecretEnv } from "./types";

/** `app_settings` key under which CAPI configuration JSON is stored. */
export const CAPI_SETTINGS_KEY = "capi";

/** Default Meta Graph API version when `FB_CAPI_API_VERSION` is unset. */
export const FB_DEFAULT_API_VERSION = "v23.0";

/** Builds the Meta Conversions API endpoint URL for a Pixel/Dataset ID. */
export const FB_EVENTS_URL = (apiVersion: string, sourceId: string) =>
  `https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(sourceId)}/events`;

/** TikTok Events API v1.3 endpoint URL. */
export const TIKTOK_EVENTS_URL = "https://business-api.tiktok.com/open_api/v1.3/event/track/";

/** Google Analytics 4 / Enhanced Conversions Measurement Protocol endpoint (`sourceId` = `G-XXXX` measurement ID). */
export const GOOGLE_EVENTS_URL = (measurementId: string) =>
  `https://www.google-analytics.com/mp/collect?measurement_id=${encodeURIComponent(measurementId)}`;

/** Default maximum number of conversions sent per CAPI dispatch run. */
export const CAPI_DEFAULT_DISPATCH_LIMIT = 25;

/** Default lookback window (hours) when a platform has no saved cursor. */
export const CAPI_DEFAULT_WINDOW_HOURS = 24;

/** Per-request HTTP timeout (milliseconds) for outbound CAPI calls. */
export const CAPI_TIMEOUT_MS = 10_000;

/** Maximum retry attempts for a single CAPI batch request. */
export const CAPI_MAX_ATTEMPTS = 2;

const sourceIdSchema = z
  .string()
  .trim()
  .max(64)
  .regex(/^[A-Za-z0-9_-]*$/);
const eventNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/);
const testEventCodeSchema = z
  .string()
  .trim()
  .max(128)
  .regex(/^[A-Za-z0-9_-]*$/);

/** Zod schema for a single ad platform's CAPI configuration. */
export const capiPlatformSchema = z.object({
  enabled: z.boolean().default(false),
  /** Facebook Pixel ID / TikTok Pixel Code（事件源 ID）。 */
  sourceId: sourceIdSchema.default(""),
  /** 平台事件名（Meta 建议 [A-Za-z][A-Za-z0-9_]{0,63}；默认 Purchase）。 */
  eventName: eventNameSchema.default("Purchase"),
  /** Facebook Test Event Code（可选，非密钥）。 */
  testEventCode: testEventCodeSchema.default(""),
  /** 已成功投递的最大 created_at（ISO8601）；空=首次从窗口起点开始。 */
  cursor: z.string().max(40).optional(),
  /** 复合游标 tiebreak：与 cursor 同时间戳的最后已投递 conversion_id。 */
  cursorId: z.string().max(256).optional(),
});

/** Strict Zod schema for the root CAPI configuration object. */
export const capiConfigSchema = z
  .object({
    schemaVersion: z.literal(1).default(1),
    facebook: capiPlatformSchema,
    tiktok: capiPlatformSchema,
    google: capiPlatformSchema.default({ enabled: false, sourceId: "", eventName: "purchase", testEventCode: "" }),
  })
  .strict();

/** Default configuration for an unconfigured CAPI platform. */
export const DEFAULT_PLATFORM_CONFIG: CapiPlatformConfig = {
  enabled: false,
  sourceId: "",
  eventName: "Purchase",
  testEventCode: "",
};

/** Default root CAPI configuration used when D1 has no valid settings row. */
export const DEFAULT_CAPI_CONFIG: CapiConfig = {
  schemaVersion: 1,
  facebook: { ...DEFAULT_PLATFORM_CONFIG },
  tiktok: { ...DEFAULT_PLATFORM_CONFIG },
  google: { ...DEFAULT_PLATFORM_CONFIG, eventName: "purchase" },
};

/** Strictly parses and validates user-submitted platform configuration, rejecting unknown keys such as tokens. */
export function parsePlatformInput(input: unknown): CapiPlatformConfig {
  return capiPlatformSchema.strict().parse(input);
}

/** Reads the persisted CAPI configuration from D1 `app_settings`, falling back to `DEFAULT_CAPI_CONFIG`. */
export async function readCapiConfig(db: D1Database): Promise<CapiConfig> {
  const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = ?", [
    CAPI_SETTINGS_KEY,
  ]);
  if (!row) return { ...DEFAULT_CAPI_CONFIG };
  try {
    const parsed = capiConfigSchema.safeParse(JSON.parse(row.value));
    return parsed.success ? parsed.data : { ...DEFAULT_CAPI_CONFIG };
  } catch {
    return { ...DEFAULT_CAPI_CONFIG };
  }
}

/** Persists the CAPI configuration to D1 `app_settings`. */
export async function saveCapiConfig(db: D1Database, config: CapiConfig): Promise<void> {
  await executeSql(
    db,
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
    [CAPI_SETTINGS_KEY, JSON.stringify(config)],
  );
}

/** Reads the global default currency from `app_settings` (`main`), falling back to `"USD"`. */
export async function readCapiCurrency(db: D1Database): Promise<string> {
  try {
    const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = 'main'");
    if (row) return mainSettingsSchema.parse(JSON.parse(row.value)).currency;
  } catch {
    // 缺省/非 JSON 主设置 → 回退 USD。
  }
  return "USD";
}

/** Returns `true` when the access token or API secret for `platform` is configured in `env`. */
export function capiTokenConfigured(env: Env | CapiSecretEnv, platform: CapiPlatform): boolean {
  const s = env as CapiSecretEnv;
  const value =
    platform === "facebook"
      ? s.FB_CAPI_ACCESS_TOKEN
      : platform === "tiktok"
        ? s.TIKTOK_EVENTS_ACCESS_TOKEN
        : s.GOOGLE_CAPI_API_SECRET;
  return typeof value === "string" && value.trim().length > 0;
}

/** Narrows a Worker `Env` binding object to `CapiSecretEnv`. */
export function capiSecretEnv(env: Env | CapiSecretEnv): CapiSecretEnv {
  return env as CapiSecretEnv;
}

/** Extracts the composite `(createdAt, conversionId)` dispatch cursor for `platform`, or `null` if unset. */
export function platformCursor(
  config: CapiConfig,
  platform: CapiPlatform,
): { createdAt: string; conversionId: string | null } | null {
  const c = config[platform].cursor;
  if (!c || c.length === 0) return null;
  const id = config[platform].cursorId;
  return { createdAt: c, conversionId: id && id.length > 0 ? id : null };
}
