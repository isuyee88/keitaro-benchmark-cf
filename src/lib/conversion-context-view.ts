// conversion-context-view.ts —— #281 转化行读模型：原始点击上下文关联的三种诚实状态。
// 只读复用 click-context / conversion_click_context 已投影的字段（IP/colo/ASN/country/UA/referrer/
// sub_ids 等），不引入任何新采集面。把 conversion_click_context 侧的六个原始状态收敛为对外可见
// 的三态（有数据/未采集/不可用），并区分「采集通道被隐私开关关闭」这一决定性的未采集原因，
// 绝不把空串/0 当作「没有」。

import type { ConversionContextState } from "../../shared/click-context";

/** #281 三态：有数据 / 未采集 / 不可用（不再用空串/0 伪装「没有」）。 */
export type ConversionContextAvailability = "available" | "not_collected" | "unavailable";

export const CONTEXT_AVAILABILITY_LABEL: Record<ConversionContextAvailability, string> = {
  available: "有数据",
  not_collected: "未采集",
  unavailable: "不可用",
};

/**
 * 当 privacy.allowCollectingData=false（collecting=false）时，采集管线整体关闭，缺失快照不会再被回填，
 * 因此非 captured 行一律归入「未采集」，而不是看似会继续推进的 expired/unavailable。captured 行是隐私
 * 关闭之前就已经落成的诚实快照，仍按「有数据」展示（隐私开关只约束后续采集，不改写既有事实）。
 */
export const PRIVACY_DISABLED_REASON = "privacy_disabled" as const;

export function contextAvailability(
  state: ConversionContextState,
  collecting: boolean = true,
): ConversionContextAvailability {
  if (state === "captured") return "available";
  if (collecting === false) return "not_collected";
  // 任务在队列中（pending/not_linked）但尚无快照 → 尚未采集；终态/历史缺列 → 不可用。
  if (state === "pending" || state === "not_linked") return "not_collected";
  // expired / unavailable / legacy_unknown
  return "unavailable";
}

/** #281 读模型需要的三态 + 原因；与 mapConversionRows 输出契约对齐。 */
export interface ConversionContextView {
  state: ConversionContextState;
  availability: ConversionContextAvailability;
  reason: string | null;
}

export function buildConversionContextView(
  state: ConversionContextState,
  collecting: boolean = true,
): ConversionContextView {
  const privacyMissing = state !== "captured" && collecting === false;
  return {
    state,
    availability: contextAvailability(state, collecting),
    reason: privacyMissing ? PRIVACY_DISABLED_REASON : null,
  };
}
