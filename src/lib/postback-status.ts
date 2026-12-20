import { POSTBACK_STATUSES } from "../../shared/postback-statuses";
import { normalizeConversionStatus, type ConversionType } from "./settings-defaults";

const MAX_TRAINING_VALUE_LENGTH = 1024;
const MAX_TRAINING_TOKENS = 50;
const MAX_STATUS_LENGTH = 128;

const TRAINING_GROUPS = [
  ["lead_status", "lead"],
  ["sale_status", "sale"],
  ["rejected_status", "rejected"],
  ["registration_status", "registration"],
  ["deposit_status", "deposit"],
  ["trash_status", "trash"],
  ...Array.from({ length: 10 }, (_, index) => [`custom${index + 1}_status`, "custom"] as const),
] as const;

const TRAINING_TYPE_BY_PARAMETER = new Map<string, string>(
  TRAINING_GROUPS.map(([parameter, typeId]) => [parameter, typeId]),
);

/** 内建 Keitaro 转化状态字典（shared/postback-statuses.ts）。这些名字本身即规范状态，
 * 与「网络私有、未训练的状态字符串」区分：存量部署的运行时快照可能早于新默认类型（如 rebill），
 * 若把规范状态误判为「未训练」丢弃，会让续费/续订回传静默消失。 */
const CANONICAL_STATUS_IDS = new Set<string>(POSTBACK_STATUSES);

/** #1188 P0-1 灰度开关取值：allow（默认，缺 status 也入账）/ warn（不入账并告警）/ ignore（不入账并记日志）。 */
export type PostbackStatusMode = "ignore" | "warn" | "allow";

/** POSTBACK_STATUS_MODE 解析：未知值/缺省一律 allow（不因 status 字段丢转化），仅显式 ignore/warn 才拦截。 */
export function postbackStatusMode(value: string | undefined): PostbackStatusMode {
  const mode = value?.trim().toLowerCase();
  return mode === "warn" || mode === "ignore" ? mode : "allow";
}

export type PostbackStatusResult =
  | {
      ok: true;
      status: string | undefined;
      statusRaw: string | undefined;
      /** false = 缺 status，或既未命中训练参数、也未命中配置类型/内建状态字典：
       * 按 Keitaro 语义忽略请求并记日志，绝不归一成 approved + sale 入账。 */
      recognized: boolean;
    }
  | { ok: false; error: "invalid_training" | "ambiguous_training" };

/** 扫描 `*_status` 训练参数，收集命中的转化类型 id；非法参数名/超长/超量返回 invalid_training。 */
function collectTrainedTypes(
  params: URLSearchParams,
  statusRaw: string,
): { ok: true; matches: Set<string> } | { ok: false; error: "invalid_training" } {
  const matches = new Set<string>();
  const lowerStatus = statusRaw.toLowerCase();
  let tokenCount = 0;
  for (const [parameter, value] of params) {
    const key = parameter.toLowerCase();
    const typeId = TRAINING_TYPE_BY_PARAMETER.get(key);
    if (!typeId) {
      if (key.endsWith("_status")) return { ok: false, error: "invalid_training" };
      continue;
    }
    if (value.length > MAX_TRAINING_VALUE_LENGTH) return { ok: false, error: "invalid_training" };
    for (const token of value.split(",")) {
      const candidate = token.trim();
      if (!candidate) continue;
      tokenCount += 1;
      if (tokenCount > MAX_TRAINING_TOKENS || candidate.length > MAX_STATUS_LENGTH) {
        return { ok: false, error: "invalid_training" };
      }
      if (candidate.toLowerCase() === lowerStatus) matches.add(typeId);
    }
  }
  return { ok: true, matches };
}

export function normalizePostbackStatus(
  raw: unknown,
  params: URLSearchParams,
  conversionTypes: ConversionType[],
): PostbackStatusResult {
  if (raw === undefined) return { ok: true, status: undefined, statusRaw: undefined, recognized: false };
  if (typeof raw !== "string") return { ok: false, error: "invalid_training" };
  const statusRaw = raw.trim();
  if (statusRaw.length > MAX_STATUS_LENGTH) return { ok: false, error: "invalid_training" };

  const trained = collectTrainedTypes(params, statusRaw);
  if (!trained.ok) return trained;
  if (trained.matches.size > 1) return { ok: false, error: "ambiguous_training" };
  const trainedType = [...trained.matches][0];
  if (trainedType) {
    const configuredType = conversionTypes.find((item) => item.id.toLowerCase() === trainedType);
    return { ok: true, status: configuredType?.id ?? trainedType, statusRaw, recognized: true };
  }

  const mapped = normalizeConversionStatus(statusRaw, conversionTypes);
  const lower = statusRaw.toLowerCase();
  const recognized =
    mapped !== statusRaw ||
    conversionTypes.some((type) => type.id.toLowerCase() === lower) ||
    CANONICAL_STATUS_IDS.has(lower);
  return { ok: true, status: mapped, statusRaw, recognized };
}
