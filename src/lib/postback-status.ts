import { normalizeConversionStatus, type ConversionType } from "./settings";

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

export type PostbackStatusResult =
  | { ok: true; status: string | undefined; statusRaw: string | undefined }
  | { ok: false; error: "invalid_training" | "ambiguous_training" };

export function normalizePostbackStatus(
  raw: unknown,
  params: URLSearchParams,
  conversionTypes: ConversionType[],
): PostbackStatusResult {
  if (raw === undefined) return { ok: true, status: undefined, statusRaw: undefined };
  if (typeof raw !== "string") return { ok: false, error: "invalid_training" };
  const statusRaw = raw.trim();
  if (statusRaw.length > MAX_STATUS_LENGTH) return { ok: false, error: "invalid_training" };

  const matches = new Set<string>();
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
      if (candidate.toLowerCase() === statusRaw.toLowerCase()) matches.add(typeId);
    }
  }

  if (matches.size > 1) return { ok: false, error: "ambiguous_training" };
  const trainedType = [...matches][0];
  if (trainedType) {
    const configuredType = conversionTypes.find((item) => item.id.toLowerCase() === trainedType);
    return { ok: true, status: configuredType?.id ?? trainedType, statusRaw };
  }
  return { ok: true, status: normalizeConversionStatus(statusRaw, conversionTypes), statusRaw };
}
