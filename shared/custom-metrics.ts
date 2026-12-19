/**
 * @module shared/custom-metrics
 * Safe AST parser, evaluator, formatter, and highlight rules for user-defined custom metrics.
 */
// custom-metrics.ts —— 自定义指标公式的**白名单解析器**（服务端校验 + 前端求值共用）。
// 目标（#14）：公式只能由报表已返回的基础指标、数字字面量、四则运算与括号构成；
// 任何未知标识符、函数调用、属性访问、比较/赋值/分号等一律拒绝——不做字符串拼接求值，
// 因此不存在注入面（不调用 eval / new Function）。
//
// 语法（递归下降）：
//   expr    := term (('+' | '-') term)*
//   term    := unary (('*' | '/') unary)*
//   unary   := ('+' | '-')* primary
//   primary := number | identifier | '(' expr ')'
//
// 该文件同时被 Worker（src/lib/settings.ts 校验）与 SPA（报表列渲染）引用，
// 故放在 shared/ 且不依赖任何运行时 API。

/** 公式可引用的基础指标：与 ReportRow / GroupedRow 的派生字段一一对应。 */
export const CUSTOM_METRIC_FIELDS = [
  "clicks",
  "uniques",
  "cost",
  "conversions",
  "revenue",
  "payout",
  "profit",
  "cr",
  "epc",
  "roi",
] as const;

/** Allowed base metric field identifier in custom metric formulas. */
export type CustomMetricField = (typeof CUSTOM_METRIC_FIELDS)[number];

/** Maximum character length for a custom metric formula expression. */
export const CUSTOM_METRIC_MAX_LENGTH = 500;

/** Parsed expression AST node for custom metric evaluation. */
export type MetricAst =
  | { kind: "num"; value: number }
  | { kind: "ref"; name: CustomMetricField }
  | { kind: "neg"; operand: MetricAst }
  | { kind: "add" | "sub" | "mul" | "div"; left: MetricAst; right: MetricAst };

/** Result of parsing a custom metric formula string. */
export type FormulaParse = { ok: true; ast: MetricAst; fields: CustomMetricField[] } | { ok: false; error: string };

type Token = { t: "num"; v: number } | { t: "ident"; v: string } | { t: "op"; v: "+" | "-" | "*" | "/" | "(" | ")" };

/** Optional i18n resolver for formula validation error messages. */
export type FormulaLabelResolver = (key: string, defaultValue: string, values?: Record<string, unknown>) => string;

function formulaMessage(
  t: FormulaLabelResolver | undefined,
  key: string,
  fallback: string,
  values?: Record<string, unknown>,
): string {
  return t ? t(`customMetricFormula.${key}`, fallback, values) : fallback;
}

class FormulaError extends Error {
  constructor(
    readonly key: string,
    readonly fallback: string,
    readonly values?: Record<string, unknown>,
  ) {
    super(fallback);
  }
}

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
      i += 1;
      continue;
    }
    if (ch >= "0" && ch <= "9") {
      let j = i;
      while (j < src.length && src[j] >= "0" && src[j] <= "9") j += 1;
      if (src[j] === ".") {
        j += 1;
        const start = j;
        while (j < src.length && src[j] >= "0" && src[j] <= "9") j += 1;
        if (j === start)
          throw new FormulaError("badDecimal", `数字格式错误：位置 ${i + 1} 的小数点后缺数字`, { pos: i + 1 });
      }
      const text = src.slice(i, j);
      const v = Number(text);
      if (!Number.isFinite(v)) throw new FormulaError("numberRange", `数字超出范围：${text}`, { value: text });
      out.push({ t: "num", v });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j += 1;
      out.push({ t: "ident", v: src.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "(" || ch === ")") {
      out.push({ t: "op", v: ch });
      i += 1;
      continue;
    }
    throw new FormulaError(
      "unsupportedChar",
      `不支持的字符 "${ch}"（位置 ${i + 1}）：只允许指标名、数字、+ - * / 和括号`,
      { char: ch, pos: i + 1 },
    );
  }
  return out;
}

/** 解析公式；失败时返回可直接展示给管理员的中文原因。 */
export function parseFormula(src: string, t?: FormulaLabelResolver): FormulaParse {
  const text = typeof src === "string" ? src.trim() : "";
  if (!text) return { ok: false, error: formulaMessage(t, "empty", "公式不能为空") };
  if (text.length > CUSTOM_METRIC_MAX_LENGTH) {
    return {
      ok: false,
      error: formulaMessage(t, "tooLong", `公式过长（最多 ${CUSTOM_METRIC_MAX_LENGTH} 字符）`, {
        max: CUSTOM_METRIC_MAX_LENGTH,
      }),
    };
  }

  let tokens: Token[];
  try {
    tokens = tokenize(text);
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof FormulaError
          ? formulaMessage(t, e.key, e.fallback, e.values)
          : formulaMessage(t, "parseFailed", "公式无法解析"),
    };
  }
  if (tokens.length === 0) return { ok: false, error: formulaMessage(t, "empty", "公式不能为空") };

  const fields = new Set<CustomMetricField>();
  let pos = 0;
  const peek = (): Token | undefined => tokens[pos];
  const isOp = (v: string): boolean => {
    const tk = peek();
    return tk?.t === "op" && tk.v === v;
  };

  function primary(): MetricAst {
    const tk = peek();
    if (!tk) throw new FormulaError("missingOperand", "公式不完整：缺少操作数");
    if (tk.t === "num") {
      pos += 1;
      return { kind: "num", value: tk.v };
    }
    if (tk.t === "ident") {
      pos += 1;
      if (!(CUSTOM_METRIC_FIELDS as readonly string[]).includes(tk.v)) {
        throw new FormulaError("unknownField", `未知指标 "${tk.v}"：可用 ${CUSTOM_METRIC_FIELDS.join(", ")}`, {
          name: tk.v,
          fields: CUSTOM_METRIC_FIELDS.join(", "),
        });
      }
      const name = tk.v as CustomMetricField;
      fields.add(name);
      return { kind: "ref", name };
    }
    if (tk.t === "op" && tk.v === "(") {
      pos += 1;
      const inner = expr();
      if (!isOp(")")) throw new FormulaError("missingParen", "括号不匹配：缺少 )");
      pos += 1;
      return inner;
    }
    throw new FormulaError("unexpectedToken", `公式不完整：遇到 "${tk.v}"，此处应为指标、数字或 (`, { token: tk.v });
  }

  function unary(): MetricAst {
    if (isOp("-")) {
      pos += 1;
      return { kind: "neg", operand: unary() };
    }
    if (isOp("+")) {
      pos += 1;
      return unary();
    }
    return primary();
  }

  function term(): MetricAst {
    let left = unary();
    for (;;) {
      if (isOp("*") || isOp("/")) {
        const op = (peek() as { v: "*" | "/" }).v;
        pos += 1;
        left = { kind: op === "*" ? "mul" : "div", left, right: unary() };
        continue;
      }
      return left;
    }
  }

  function expr(): MetricAst {
    let left = term();
    for (;;) {
      if (isOp("+") || isOp("-")) {
        const op = (peek() as { v: "+" | "-" }).v;
        pos += 1;
        left = { kind: op === "+" ? "add" : "sub", left, right: term() };
        continue;
      }
      return left;
    }
  }

  try {
    const ast = expr();
    if (pos !== tokens.length) {
      const tk = tokens[pos];
      const shown = tk.t === "num" ? String(tk.v) : tk.v;
      throw new FormulaError("trailing", `公式有多余内容："${shown}"`, { shown });
    }
    // 只由数字与运算符组成（如 "1 + 2"）没有报表含义，视为无效。
    if (fields.size === 0) throw new FormulaError("needsField", "公式至少要引用一个指标");
    return { ok: true, ast, fields: [...fields] };
  } catch (e) {
    return {
      ok: false,
      error:
        e instanceof FormulaError
          ? formulaMessage(t, e.key, e.fallback, e.values)
          : formulaMessage(t, "parseFailed", "公式无法解析"),
    };
  }
}

/** 便捷校验：合法返回 null，非法返回原因。 */
export function formulaError(src: string, t?: FormulaLabelResolver): string | null {
  const r = parseFormula(src, t);
  return r.ok ? null : r.error;
}

const MAX_ABS_RESULT = 1e15;

/**
 * 求值。缺失字段按 0 计算；除零返回 0（报表里 0/0 是常态，不产生 Infinity/NaN）；
 * 结果非有限或超量级时同样回落 0，保证列渲染永不出现 NaN。
 */
export function evaluateFormula(
  ast: MetricAst,
  values: Partial<Record<CustomMetricField, number | undefined>>,
): number {
  const raw = evalNode(ast, values);
  if (!Number.isFinite(raw) || Math.abs(raw) > MAX_ABS_RESULT) return 0;
  return raw;
}

function evalNode(ast: MetricAst, values: Partial<Record<CustomMetricField, number | undefined>>): number {
  switch (ast.kind) {
    case "num":
      return ast.value;
    case "ref": {
      const v = values[ast.name];
      return typeof v === "number" && Number.isFinite(v) ? v : 0;
    }
    case "neg":
      return -evalNode(ast.operand, values);
    case "add":
      return evalNode(ast.left, values) + evalNode(ast.right, values);
    case "sub":
      return evalNode(ast.left, values) - evalNode(ast.right, values);
    case "mul":
      return evalNode(ast.left, values) * evalNode(ast.right, values);
    case "div": {
      const denom = evalNode(ast.right, values);
      if (denom === 0) return 0;
      return evalNode(ast.left, values) / denom;
    }
  }
}

/** 按指标的 format/decimals 渲染（货币符号由调用方加，避免 shared 依赖 UI 币种表）。 */
export function formatMetricValue(value: number, format: "number" | "money" | "percent", decimals: number): string {
  const v = Number.isFinite(value) ? value : 0;
  const digits = Math.max(0, Math.min(6, Math.trunc(decimals)));
  if (format === "percent") return `${(v * 100).toFixed(digits)}%`;
  if (format === "number") return v.toFixed(digits);
  return v.toFixed(digits);
}

// #48 Highlighting：条件格式作为指标属性（Keitaro custom_metrics Highlighting 列）。
// 规则 = 操作符 + 阈值，命中时值按 tone 显示（"neg" 红 / "pos" 绿）；不以色为唯一通道——
// 调用方需叠加符号（▲▼），与 #54 B3 的 ToneValue 双通道口径一致。

/** Comparison operator for conditional metric highlight rules. */
export type HighlightOp = "<" | "<=" | ">" | ">=";

/** Conditional highlight rule applied to evaluated custom metric cells. */
export interface HighlightRule {
  op: HighlightOp;
  threshold: number;
  tone: "neg" | "pos";
}

/** 也可以整体关闭高亮（用户未配置时）。 */
export function highlightTone(rule: HighlightRule | undefined, value: number): "neg" | "pos" | null {
  if (!rule || !Number.isFinite(value)) return null;
  const hit =
    rule.op === "<"
      ? value < rule.threshold
      : rule.op === "<="
        ? value <= rule.threshold
        : rule.op === ">"
          ? value > rule.threshold
          : value >= rule.threshold;
  return hit ? rule.tone : null;
}

/** Maximum number of highlight rules allowed per custom metric. */
export const HIGHLIGHT_RULES_MAX = 2;
