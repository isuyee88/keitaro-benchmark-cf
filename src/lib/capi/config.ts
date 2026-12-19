/**
 * CAPI configuration schemas, D1 settings persistence, and secret-env helpers.
 *
 * @module lib/capi/config
 */

import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";

import type { Env } from "../../types";
import { executeSql, queryAll, queryOne } from "../../infra/db";
import { mainSettingsSchema } from "../settings";
import {
  CAPI_PLATFORMS,
  type CapiConfig,
  type CapiPlatform,
  type CapiPlatformConfig,
  type CapiSecretEnv,
} from "./types";

/** `app_settings` key under which CAPI configuration JSON is stored. */
export const CAPI_SETTINGS_KEY = "capi";

/** Per-platform independent cursor key in `app_settings` to avoid concurrent RMW clobbering. */
export const CAPI_CURSOR_KEY = (platform: CapiPlatform): string => `capi:cursor:${platform}`;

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

function isNewerCursor(
  nextAt: string,
  nextId: string | undefined,
  curAt: string | undefined,
  curId: string | undefined,
): boolean {
  if (!curAt) return true;
  if (nextAt > curAt) return true;
  return nextAt === curAt && (nextId ?? "") > (curId ?? "");
}

function parseCursorRow(value: string): { cursor: string; cursorId?: string } | null {
  try {
    const parsed = JSON.parse(value) as { cursor?: unknown; cursorId?: unknown };
    if (typeof parsed.cursor !== "string" || parsed.cursor.length === 0) return null;
    return {
      cursor: parsed.cursor,
      ...(typeof parsed.cursorId === "string" && parsed.cursorId.length > 0 ? { cursorId: parsed.cursorId } : {}),
    };
  } catch {
    return null;
  }
}

/** Reads the persisted CAPI configuration from D1 `app_settings`, merging newer `capi:cursor:<platform>` rows. */
export async function readCapiConfig(db: D1Database): Promise<CapiConfig> {
  const keys = [CAPI_SETTINGS_KEY, ...CAPI_PLATFORMS.map((p) => CAPI_CURSOR_KEY(p))];
  const rows = await queryAll<{ key: string; value: string }>(
    db,
    `SELECT key, value FROM app_settings WHERE key IN (${keys.map(() => "?").join(",")})`,
    keys,
  );
  const byKey = new Map(rows.map((r) => [r.key, r.value]));
  const rawConfig = byKey.get(CAPI_SETTINGS_KEY);
  let config: CapiConfig = {
    schemaVersion: 1,
    facebook: { ...DEFAULT_PLATFORM_CONFIG },
    tiktok: { ...DEFAULT_PLATFORM_CONFIG },
    google: { ...DEFAULT_PLATFORM_CONFIG, eventName: "purchase" },
  };
  if (rawConfig) {
    try {
      const parsed = capiConfigSchema.safeParse(JSON.parse(rawConfig));
      if (parsed.success) config = parsed.data;
    } catch {
      // fall back to default config
    }
  }
  for (const platform of CAPI_PLATFORMS) {
    const rawCursor = byKey.get(CAPI_CURSOR_KEY(platform));
    if (!rawCursor) continue;
    const c = parseCursorRow(rawCursor);
    if (c && isNewerCursor(c.cursor, c.cursorId, config[platform].cursor, config[platform].cursorId)) {
      config[platform].cursor = c.cursor;
      if (c.cursorId !== undefined) config[platform].cursorId = c.cursorId;
      else delete config[platform].cursorId;
    }
  }
  return config;
}

/** Reads the independent per-platform cursor row (`capi:cursor:<platform>`). */
export async function readCapiPlatformCursor(
  db: D1Database,
  platform: CapiPlatform,
): Promise<{ cursor: string; cursorId?: string } | null> {
  const row = await queryOne<{ value: string }>(db, "SELECT value FROM app_settings WHERE key = ?", [
    CAPI_CURSOR_KEY(platform),
  ]);
  return row ? parseCursorRow(row.value) : null;
}

/** Atomically advances the independent per-platform cursor row (`capi:cursor:<platform>`). */
export async function saveCapiPlatformCursor(
  db: D1Database,
  platform: CapiPlatform,
  createdAt: string,
  conversionId?: string,
): Promise<void> {
  const nextId = conversionId ?? "";
  const payload = JSON.stringify({ cursor: createdAt, cursorId: nextId });
  await executeSql(
    db,
    `INSERT INTO app_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
       WHERE COALESCE(json_extract(app_settings.value, '$.cursor'), '') < ?
          OR (json_extract(app_settings.value, '$.cursor') = ?
              AND COALESCE(json_extract(app_settings.value, '$.cursorId'), '') < ?)`,
    [CAPI_CURSOR_KEY(platform), payload, createdAt, createdAt, nextId],
  );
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
