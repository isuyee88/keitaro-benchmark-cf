// custom-metric-form.ts —— #1547：Custom metric 弹窗字段校验，与 Save 禁用同源。
// 边界镜像后端 customMetricSchema：name ≤100、decimals 0..6 整数、highlighting ≤2 且阈值有限、formula 走共享白名单。

import {
  CUSTOM_METRIC_MAX_LENGTH,
  HIGHLIGHT_RULES_MAX,
  formulaError as sharedFormulaError,
} from "../../../shared/custom-metrics";

export interface CustomMetricDraftLike {
  name: string;
  formula: string;
  decimals: number;
  highlighting: ReadonlyArray<{ op: string; threshold: number; tone: string }>;
}

export interface CustomMetricValidation {
  ok: boolean;
  nameError: string | null;
  formulaError: string | null;
  decimalsError: string | null;
  highlightingError: string | null;
  canSave: boolean;
}

export function validateCustomMetricDraft(draft: CustomMetricDraftLike): CustomMetricValidation {
  const name = draft.name.trim();
  let nameError: string | null = null;
  if (!name) nameError = "Name is required.";
  else if (name.length > 100) nameError = "Name must be at most 100 characters.";

  const formula = draft.formula.trim();
  let formulaError: string | null = null;
  if (!formula) formulaError = "Formula is required.";
  else if (formula.length > CUSTOM_METRIC_MAX_LENGTH) {
    formulaError = `Formula must be at most ${CUSTOM_METRIC_MAX_LENGTH} characters.`;
  } else {
    formulaError = sharedFormulaError(formula);
  }

  let decimalsError: string | null = null;
  if (!Number.isInteger(draft.decimals) || draft.decimals < 0 || draft.decimals > 6) {
    decimalsError = "Decimals must be a whole number between 0 and 6.";
  }

  let highlightingError: string | null = null;
  if (draft.highlighting.length > HIGHLIGHT_RULES_MAX) {
    highlightingError = `At most ${HIGHLIGHT_RULES_MAX} highlighting rules are allowed.`;
  } else if (draft.highlighting.some((rule) => !Number.isFinite(rule.threshold))) {
    highlightingError = "Highlight thresholds must be finite numbers.";
  }

  const ok = nameError === null && formulaError === null && decimalsError === null && highlightingError === null;
  return { ok, nameError, formulaError, decimalsError, highlightingError, canSave: ok };
}
