/**
 * src/lib/v1-runtime-config.ts —— Next-Gen v2 L3b 四层配置治理（KV `config:runtime:v1` 单一事实源）。
 *
 * 契约：
 * - 严格白名单 + 数值区间校验，`.strict()` 纵深拒绝任何未知或敏感键名；
 * - KV 读写一律经 `src/infra/cache`（`readKvJson` / `writeKvJson`）；
 * - 写操作强制乐观锁 `expectedVersion` + `executeIdempotentWrite`（幂等/Dry-Run/entity_revisions 审计）。
 */
import { z } from "zod";
import { readKvJson, writeKvJson, type KvLike } from "../infra/cache";
import type { DbLike } from "../infra/db";
import {
  DEFAULT_CAPACITY_HIGH_WATERMARK_TTL_SEC,
  DEFAULT_CONFIG_SELECTOR_MEMO_MS,
  DEFAULT_REPORT_CACHE_TTL_SEC,
  DEFAULT_SLO_CACHE_HIT_PCT,
  DEFAULT_SLO_CLICK_P95_MS,
} from "./env-tuning";
import { executeIdempotentWrite, type IdempotentWriteOutcome, type WriteEnvelopeHeaders } from "./v1-write-guard";

export const RUNTIME_CONFIG_KV_KEY = "config:runtime:v1";

export const v1RuntimeConfigValuesSchema = z
  .object({
    SNAPSHOT_MEMO_TTL_MS: z.number().int().min(1000).max(300_000).default(DEFAULT_CONFIG_SELECTOR_MEMO_MS),
    SNAPSHOT_EDGE_TTL_SEC: z.number().int().min(30).max(86_400).default(300),
    REPORT_CACHE_TTL_SEC: z.number().int().min(5).max(3600).default(DEFAULT_REPORT_CACHE_TTL_SEC),
    CAP_HIGH_WATERMARK_TTL_SEC: z.number().int().min(5).max(300).default(DEFAULT_CAPACITY_HIGH_WATERMARK_TTL_SEC),
    DO_TIMEOUT_MS: z.number().int().min(20).max(2000).default(80),
    SLO_CLICK_P95_MS: z.number().int().min(30).max(2000).default(DEFAULT_SLO_CLICK_P95_MS),
    SLO_CACHE_HIT_PCT: z.number().min(50).max(100).default(DEFAULT_SLO_CACHE_HIT_PCT),
    AUTO_BUDGET_MAX_STEP_PCT: z.number().min(5).max(100).default(30),
    AUTO_DAILY_BUDGET_CAP_USD: z.number().min(10).max(50_000).default(500),
    AUTO_COOLDOWN_HOURS: z.number().int().min(1).max(168).default(4),
    STOP_LOSS_MIN_CLICKS: z.number().int().min(10).max(5000).default(50),
    STOP_LOSS_ROI_PCT: z.number().min(-100).max(0).default(-40),
  })
  .strict();

export type V1RuntimeConfigValues = z.infer<typeof v1RuntimeConfigValuesSchema>;

export const DEFAULT_RUNTIME_CONFIG_VALUES: V1RuntimeConfigValues = Object.freeze(
  v1RuntimeConfigValuesSchema.parse({}),
);

export const v1RuntimeConfigStateSchema = z.object({
  version: z.number().int().min(0),
  updatedAt: z.string().nullable(),
  updatedBy: z.string().nullable(),
  values: v1RuntimeConfigValuesSchema,
});
export type V1RuntimeConfigState = z.infer<typeof v1RuntimeConfigStateSchema>;

export const v1RuntimeConfigPutSchema = z
  .object({
    expectedVersion: z.number().int().min(0),
    patch: v1RuntimeConfigValuesSchema.partial().refine((obj) => Object.keys(obj).length > 0, {
      message: "patch must contain at least one allowed runtime config key",
    }),
  })
  .strict();
export type V1RuntimeConfigPutInput = z.infer<typeof v1RuntimeConfigPutSchema>;

export async function readRuntimeConfigState(kv: KvLike | null | undefined): Promise<V1RuntimeConfigState> {
  if (!kv) {
    return { version: 0, updatedAt: null, updatedBy: null, values: { ...DEFAULT_RUNTIME_CONFIG_VALUES } };
  }
  const raw = await readKvJson<unknown>(kv, RUNTIME_CONFIG_KV_KEY);
  const parsed = v1RuntimeConfigStateSchema.safeParse(raw);
  if (!parsed.success) {
    return { version: 0, updatedAt: null, updatedBy: null, values: { ...DEFAULT_RUNTIME_CONFIG_VALUES } };
  }
  return parsed.data;
}

export interface V1RuntimeConfigPutResult {
  dryRun: boolean;
  version: number;
  nextVersion: number;
  values: V1RuntimeConfigValues;
}

export type UpdateRuntimeConfigResult =
  | { kind: "version_conflict"; currentVersion: number }
  | { kind: "write_outcome"; outcome: IdempotentWriteOutcome<V1RuntimeConfigPutResult> };

export async function updateRuntimeConfigIdempotent(
  db: DbLike,
  kv: KvLike | null | undefined,
  params: {
    input: V1RuntimeConfigPutInput;
    headers: WriteEnvelopeHeaders;
    route: string;
  },
): Promise<UpdateRuntimeConfigResult> {
  const current = await readRuntimeConfigState(kv);
  if (params.input.expectedVersion !== current.version) {
    return { kind: "version_conflict", currentVersion: current.version };
  }

  const nextVersion = current.version + 1;
  const nextValues = v1RuntimeConfigValuesSchema.parse({ ...current.values, ...params.input.patch });
  const nowIso = new Date().toISOString();
  const nextState: V1RuntimeConfigState = {
    version: nextVersion,
    updatedAt: nowIso,
    updatedBy: params.headers.actorTrace,
    values: nextValues,
  };

  const outcome = await executeIdempotentWrite<V1RuntimeConfigPutResult>(db, {
    headers: params.headers,
    method: "PUT",
    path: params.route,
    payload: params.input,
    plan: () => ({
      statusCode: 200,
      responseBody: {
        dryRun: params.headers.dryRun,
        version: params.headers.dryRun ? current.version : nextVersion,
        nextVersion,
        values: nextValues,
      },
      statements: [],
      revisions: [
        {
          entityType: "runtime_config",
          entityId: RUNTIME_CONFIG_KV_KEY,
          action: "v1_runtime_config_put",
          before: current,
          after: nextState,
          actorTrace: params.headers.actorTrace,
        },
      ],
    }),
  });

  if (outcome.kind === "committed" && kv) {
    await writeKvJson(kv, RUNTIME_CONFIG_KV_KEY, nextState);
  }
  return { kind: "write_outcome", outcome };
}
