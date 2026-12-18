/**
 * @module shared/smart-form-formula
 * Pure recursive-descent arithmetic expression parser and evaluator for Smart Form
 * calculated fields. Strictly avoids eval / new Function (#1686).
 */

type Token =
  | { type: "number"; value: number }
  | { type: "ident"; value: string }
  | { type: "op"; value: "+" | "-" | "*" | "/" | "%" }
  | { type: "paren"; value: "(" | ")" }
  | { type: "comma" };

const MAX_EXPR_LENGTH = 512;
const MAX_DEPTH = 24;

function readBracedIdent(input: string, start: number): { token: Token; next: number } | null {
  const end = input.indexOf("}", start + 1);
  if (end === -1) return null;
  const ident = input.slice(start + 1, end).trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(ident)) return null;
  return { token: { type: "ident", value: ident }, next: end + 1 };
}

function readNumberToken(input: string, start: number): { token: Token; next: number } | null {
  let j = start;
  while (j < input.length && /[0-9.]/.test(input[j])) j += 1;
  const num = Number(input.slice(start, j));
  if (!Number.isFinite(num)) return null;
  return { token: { type: "number", value: num }, next: j };
}

function readWordToken(input: string, start: number): { token: Token; next: number } {
  let j = start;
  while (j < input.length && /[a-zA-Z0-9_]/.test(input[j])) j += 1;
  return { token: { type: "ident", value: input.slice(start, j) }, next: j };
}

function readSingleCharToken(ch: string): Token | null {
  if (ch === "+" || ch === "-" || ch === "*" || ch === "/" || ch === "%") return { type: "op", value: ch };
  if (ch === "(" || ch === ")") return { type: "paren", value: ch };
  if (ch === ",") return { type: "comma" };
  return null;
}

function tokenizeFormula(input: string): Token[] | null {
  if (input.length > MAX_EXPR_LENGTH) return null;
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    const read =
      ch === "{"
        ? readBracedIdent(input, i)
        : /[0-9.]/.test(ch)
          ? readNumberToken(input, i)
          : /[a-zA-Z_]/.test(ch)
            ? readWordToken(input, i)
            : null;
    if (read) {
      tokens.push(read.token);
      i = read.next;
      continue;
    }
    const single = readSingleCharToken(ch);
    if (!single) return null;
    tokens.push(single);
    i += 1;
  }
  return tokens;
}

const SAFE_FNS: Record<string, (args: number[]) => number | null> = {
  min: (a) => (a.length >= 1 ? Math.min(...a) : null),
  max: (a) => (a.length >= 1 ? Math.max(...a) : null),
  abs: (a) => (a.length === 1 ? Math.abs(a[0]) : null),
  floor: (a) => (a.length === 1 ? Math.floor(a[0]) : null),
  ceil: (a) => (a.length === 1 ? Math.ceil(a[0]) : null),
  round: (a) => {
    if (a.length !== 1 && a.length !== 2) return null;
    const factor = 10 ** Math.max(0, Math.min(6, Math.trunc(a[1] ?? 0)));
    return Math.round(a[0] * factor) / factor;
  },
  clamp: (a) => (a.length === 3 ? Math.min(Math.max(a[0], a[1]), a[2]) : null),
  if: (a) => (a.length === 3 ? (a[0] !== 0 ? a[1] : a[2]) : null),
};

function applySafeFn(name: string, args: number[]): number | null {
  const fn = SAFE_FNS[name.toLowerCase()];
  return fn ? fn(args) : null;
}

class FormulaParser {
  private pos = 0;
  private depth = 0;
  constructor(
    private readonly tokens: Token[],
    private readonly vars: Record<string, number>,
  ) {}

  parse(): number | null {
    const val = this.parseAddSub();
    if (val === null || this.pos !== this.tokens.length) return null;
    return Number.isFinite(val) ? val : 0;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private parseAddSub(): number | null {
    let left = this.parseMulDiv();
    if (left === null) return null;
    while (true) {
      const tok = this.peek();
      if (!tok || tok.type !== "op" || (tok.value !== "+" && tok.value !== "-")) break;
      this.pos += 1;
      const right = this.parseMulDiv();
      if (right === null) return null;
      left = tok.value === "+" ? left + right : left - right;
    }
    return left;
  }

  private parseMulDiv(): number | null {
    let left = this.parseUnary();
    if (left === null) return null;
    while (true) {
      const tok = this.peek();
      if (!tok || tok.type !== "op" || (tok.value !== "*" && tok.value !== "/" && tok.value !== "%")) break;
      this.pos += 1;
      const right = this.parseUnary();
      if (right === null) return null;
      if (tok.value === "*") left *= right;
      else if (tok.value === "/") left = right === 0 ? 0 : left / right;
      else left = right === 0 ? 0 : left % right;
    }
    return left;
  }

  private parseUnary(): number | null {
    const tok = this.peek();
    if (tok && tok.type === "op" && (tok.value === "+" || tok.value === "-")) {
      this.pos += 1;
      const val = this.parseUnary();
      return val === null ? null : tok.value === "-" ? -val : val;
    }
    return this.parsePrimary();
  }

  private parseIdent(name: string): number | null {
    const next = this.peek();
    if (next && next.type === "paren" && next.value === "(") return this.parseFunctionCall(name);
    const raw = this.vars[name];
    return typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
  }

  private parseParenthesized(): number | null {
    const inner = this.parseAddSub();
    const close = this.peek();
    if (inner === null || !close || close.type !== "paren" || close.value !== ")") return null;
    this.pos += 1;
    return inner;
  }

  private parsePrimary(): number | null {
    if (++this.depth > MAX_DEPTH) return null;
    const tok = this.peek();
    let out: number | null = null;
    if (tok?.type === "number") {
      this.pos += 1;
      out = tok.value;
    } else if (tok?.type === "ident") {
      this.pos += 1;
      out = this.parseIdent(tok.value);
    } else if (tok?.type === "paren" && tok.value === "(") {
      this.pos += 1;
      out = this.parseParenthesized();
    }
    this.depth -= 1;
    return out;
  }

  private parseFunctionCall(name: string): number | null {
    this.pos += 1;
    const args: number[] = [];
    const first = this.peek();
    if (first && first.type === "paren" && first.value === ")") {
      this.pos += 1;
      return applySafeFn(name, args);
    }
    while (true) {
      const arg = this.parseAddSub();
      if (arg === null) return null;
      args.push(arg);
      const sep = this.peek();
      if (sep?.type === "comma") {
        this.pos += 1;
        continue;
      }
      if (sep?.type === "paren" && sep.value === ")") {
        this.pos += 1;
        return applySafeFn(name, args);
      }
      return null;
    }
  }
}

export function evaluateSmartFormula(
  expression: string,
  variables: Record<string, number>,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = expression.trim();
  if (!trimmed) return { ok: true, value: 0 };
  const tokens = tokenizeFormula(trimmed);
  if (!tokens) return { ok: false, error: "Invalid formula syntax or disallowed token" };
  const result = new FormulaParser(tokens, variables).parse();
  if (result === null) return { ok: false, error: "Unable to evaluate formula expression" };
  return { ok: true, value: result };
}
