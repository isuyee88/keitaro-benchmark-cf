/**
 * CAPI configuration Zod schemas (admin input validation) + re-exported runtime helpers.
 *
 * @module lib/capi/config
 */

import { z } from "zod";
import type { CapiPlatformConfig } from "./types";

export {
  CAPI_CURSOR_KEY,
  CAPI_DEFAULT_DISPATCH_LIMIT,
  CAPI_DEFAULT_WINDOW_HOURS,
  CAPI_MAX_ATTEMPTS,
  CAPI_SETTINGS_KEY,
  CAPI_TIMEOUT_MS,
  DEFAULT_CAPI_CONFIG,
  DEFAULT_PLATFORM_CONFIG,
  FB_DEFAULT_API_VERSION,
  FB_EVENTS_URL,
  GOOGLE_EVENTS_URL,
  REDDIT_EVENTS_URL,
  TIKTOK_EVENTS_URL,
  capiSecretEnv,
  capiTokenConfigured,
  platformCursor,
  readCapiConfig,
  readCapiCurrency,
  readCapiPlatformCursor,
  saveCapiConfig,
  saveCapiPlatformCursor,
} from "./runtime-config";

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
    reddit: capiPlatformSchema.default({ enabled: false, sourceId: "", eventName: "Purchase", testEventCode: "" }),
  })
  .strict();

/** Strictly parses and validates user-submitted platform configuration, rejecting unknown keys such as tokens. */
export function parsePlatformInput(input: unknown): CapiPlatformConfig {
  return capiPlatformSchema.strict().parse(input);
}
