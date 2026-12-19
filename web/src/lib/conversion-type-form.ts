// conversion-type-form.ts —— #1547：Conversion type 弹窗字段校验，与 Save 禁用同源。
// 边界镜像后端 src/lib/settings.ts conversionTypeSchema：name ≤100、values ≤30 项且每项 ≤50、snippet ≤4000。

export const MAX_CONVERSION_TYPE_NAME = 100;
export const MAX_CONVERSION_VALUES = 30;
export const MAX_CONVERSION_VALUE_LENGTH = 50;
export const MAX_TRACKING_SNIPPET = 4000;

export interface ConversionTypeDraftInput {
  name: string;
  valuesText: string;
  trackingSnippet?: string;
}

export interface ConversionTypeValidation {
  nameError: string | null;
  valuesError: string | null;
  snippetError: string | null;
  values: string[];
  canSave: boolean;
}

/** 参数值输入：逗号分隔、去首尾空白、丢弃空项（",,," 视为未填写）。 */
export function parseConversionValues(text: string): string[] {
  return text
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

export function validateConversionTypeDraft(input: ConversionTypeDraftInput): ConversionTypeValidation {
  const name = input.name.trim();
  const values = parseConversionValues(input.valuesText);
  const snippet = input.trackingSnippet ?? "";

  let nameError: string | null = null;
  if (!name) nameError = "Name is required.";
  else if (name.length > MAX_CONVERSION_TYPE_NAME) {
    nameError = `Name must be at most ${MAX_CONVERSION_TYPE_NAME} characters.`;
  }

  let valuesError: string | null = null;
  if (values.length === 0) valuesError = "Enter at least one parameter value (comma separated).";
  else if (values.length > MAX_CONVERSION_VALUES) {
    valuesError = `At most ${MAX_CONVERSION_VALUES} parameter values are allowed.`;
  } else if (values.some((value) => value.length > MAX_CONVERSION_VALUE_LENGTH)) {
    valuesError = `Each parameter value must be at most ${MAX_CONVERSION_VALUE_LENGTH} characters.`;
  }

  let snippetError: string | null = null;
  if (snippet.length > MAX_TRACKING_SNIPPET) {
    snippetError = `Tracking snippet must be at most ${MAX_TRACKING_SNIPPET} characters.`;
  }

  return {
    nameError,
    valuesError,
    snippetError,
    values,
    canSave: nameError === null && valuesError === null && snippetError === null,
  };
}
