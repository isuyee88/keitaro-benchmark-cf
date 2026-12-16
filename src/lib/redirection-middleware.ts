import { parseFlowFilters } from "../../shared/flow-filters";
import {
  pickDeterministicMiddlewareVariant,
  type MiddlewareRoutingRule,
  type MiddlewareVariant,
} from "../../shared/middleware-routing";
import type { NormalizedClickInput } from "./click-input";
import { evaluateFlowFilters } from "./flow-filter-runtime";

/**
 * redirection-middleware.ts —— MaxConv Redirection Middleware 语义与安全护栏（纯函数）。
 *
 * 参考 https://maxconv.com/docs/advanced/re-middleware/ 与 docs/plans/landing-redirection-middleware.md：
 * - 全局在 Settings → Main 配置 `redirectionMiddlewareUrl`（含 `{target}` 占位符，例如 `https://domain.com/go.html?url={target}`
 *   或指向本部署内置托管中间页 `https://p.isuyee.com/lp-go?url={target}`）。
 * - 着陆页（或 Offer）重定向方式选 `middleware`：
 *   - middleware URL 已配置且合法：302 重定向到展开 `{target}`（url-encoded 真实目标）的 middleware URL；
 *   - middleware URL 为空（已关闭）或非法：按 MaxConv 规格自动回退到 `without_referrer`（Meta Refresh - No Referrer）。
 * - 托管中间页 `/lp-go`（形态 A）：读取 query 里的目标 URL，仅允许 `https:`（回环开发允许 `http:`），
 *   可选按 `middlewareAllowedHosts` 白名单校验主机；非法或缺失时渲染错误页，绝不跳转到任意/危险协议。
 */

const ENCODER = new TextEncoder();
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_URL_BYTES = 8192;
const MAX_TARGET_BYTES = 16384;

function hasControlCharsOrSpaces(value: string): boolean {
  if (value.trim() !== value) return true;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

/** 校验全局 Redirection Middleware URL 模板：空串=关闭；非空须为合法 http(s) URL 且包含 `{target}` 占位符。 */
export function isValidMiddlewareTemplate(template: string): boolean {
  if (template === "") return true;
  if (
    typeof template !== "string" ||
    hasControlCharsOrSpaces(template) ||
    ENCODER.encode(template).length > MAX_URL_BYTES
  ) {
    return false;
  }
  const idx = template.indexOf("{target}");
  if (idx < 0 || template.indexOf("{target}", idx + 8) >= 0) return false;
  // `{target}` 不得放在 scheme/authority 内（避免被构造出恶意 host）。
  const probe = template.replace("{target}", "https%3A%2F%2Fexample.invalid%2F");
  if (/[{}]/.test(probe)) return false;
  try {
    const parsed = new URL(probe);
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname))) {
      return false;
    }
    return !!parsed.hostname && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

/** 展开 middleware URL 模板，将 `{target}` 替换为 `encodeURIComponent(targetUrl)`；无效模板返回 null（由调用方回退 without_referrer）。 */
export function buildMiddlewareRedirectUrl(template: string, targetUrl: string): string | null {
  const trimmed = template.trim();
  if (!trimmed || !isValidMiddlewareTemplate(trimmed)) return null;
  if (!targetUrl || ENCODER.encode(targetUrl).length > MAX_TARGET_BYTES) return null;
  const expanded = trimmed.replace("{target}", encodeURIComponent(targetUrl));
  if (ENCODER.encode(expanded).length > MAX_TARGET_BYTES) return null;
  try {
    const parsed = new URL(expanded);
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname))) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/** 解析逗号/换行分隔的允许主机白名单（小写、去重）；空数组代表不启用主机白名单。 */
export function parseAllowedHosts(raw: string): string[] {
  if (!raw) return [];
  return [
    ...new Set(
      raw
        .normalize("NFKC")
        .split(/[\s,;\n\r]+/)
        .map((item) => item.trim().toLowerCase().replace(/\.+$/, ""))
        .filter(Boolean),
    ),
  ];
}

function hostMatchesRule(hostname: string, rule: string): boolean {
  const host = hostname.toLowerCase().replace(/\.+$/, "");
  if (rule.startsWith("*.")) {
    const base = rule.slice(2);
    return base.length > 0 && (host === base || host.endsWith(`.${base}`));
  }
  return host === rule;
}

function isSafeTargetProtocol(parsed: URL): boolean {
  if (parsed.protocol === "https:") return true;
  return parsed.protocol === "http:" && LOOPBACK_HOSTS.has(parsed.hostname);
}

function hasValidTargetShape(rawTarget: unknown): rawTarget is string {
  if (typeof rawTarget !== "string" || !rawTarget) return false;
  return (
    !hasControlCharsOrSpaces(rawTarget) &&
    !rawTarget.includes("\\") &&
    ENCODER.encode(rawTarget).length <= MAX_TARGET_BYTES
  );
}

/**
 * 校验托管中间页 `/lp-go` 收到的目标 URL：
 * - 拒绝非字符串、控制字符、空白、相对路径、`//host`、`javascript:`、`data:`、`http:`（回环除外）、带凭证 URL；
 * - 若配置了非空白名单，主机必须命中任一规则（支持 `*.example.com` 通配）。
 */
export function validateMiddlewareTarget(
  rawTarget: string | null | undefined,
  allowedHosts: readonly string[] = [],
): { ok: true; url: string } | { ok: false; reason: string } {
  if (!rawTarget) return { ok: false, reason: "missing_target" };
  if (!hasValidTargetShape(rawTarget)) return { ok: false, reason: "invalid_target_format" };
  if (rawTarget.startsWith("//")) return { ok: false, reason: "protocol_relative_rejected" };
  let parsed: URL;
  try {
    parsed = new URL(rawTarget);
  } catch {
    return { ok: false, reason: "malformed_url" };
  }
  if (!isSafeTargetProtocol(parsed)) return { ok: false, reason: "unsafe_protocol" };
  if (!parsed.hostname || parsed.username || parsed.password) return { ok: false, reason: "unsafe_authority" };
  if (allowedHosts.length > 0 && !allowedHosts.some((rule) => hostMatchesRule(parsed.hostname, rule))) {
    return { ok: false, reason: "host_not_allowed" };
  }
  return { ok: true, url: parsed.toString() };
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeScriptString(value: string): string {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
}

const SECURITY_HEADERS = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "Content-Type": "text/html; charset=utf-8",
} as const;

/** 渲染托管中间页 `/lp-go` 响应：目标合法时输出 no-referrer JS+Meta 跳转页；非法时返回 400 错误页，绝不跳转。 */
export function renderHostedMiddlewareResponse(
  rawTarget: string | null | undefined,
  allowedHosts: readonly string[] = [],
): Response {
  const checked = validateMiddlewareTarget(rawTarget, allowedHosts);
  if (!checked.ok) {
    return new Response(
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Invalid Redirect Target</title></head><body><p>Redirect blocked: ${escapeHtmlAttr(checked.reason)}</p></body></html>`,
      { status: 400, headers: SECURITY_HEADERS },
    );
  }
  const attr = escapeHtmlAttr(checked.url);
  const js = escapeScriptString(checked.url);
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Redirecting</title><script>window.location.replace(${js});</script><noscript><meta http-equiv="refresh" content="0;url=${attr}"></noscript></head><body><a href="${attr}" rel="noreferrer noopener">Continue</a></body></html>`,
    { status: 200, headers: SECURITY_HEADERS },
  );
}

export interface MiddlewareRoutingMatch {
  rule: MiddlewareRoutingRule;
  variant: MiddlewareVariant;
}

/**
 * 复用 Flow 三值条件过滤引擎评估中间件路由规则：
 * - 按顺序返回第一条启用的、过滤条件匹配（或无过滤条件）且存在可用权重变体的规则；
 * - 确定性 FNV-1a 分桶（同一 seed 永远命中同一 A/B 变体）。
 */
export function evaluateMiddlewareRouting(
  rules: readonly MiddlewareRoutingRule[],
  input: NormalizedClickInput,
  seed: string,
): MiddlewareRoutingMatch | null {
  for (const rule of rules) {
    if (!rule.enabled) continue;
    if (rule.filters) {
      const parsed = parseFlowFilters(rule.filters);
      if (!parsed.ok) continue;
      if (evaluateFlowFilters(parsed.config, input).state !== "match") continue;
    }
    const variant = pickDeterministicMiddlewareVariant(rule.variants, seed);
    if (variant) return { rule, variant };
  }
  return null;
}

/**
 * 将已校验的 `{target}` URL 安全注入到中间着陆页 HTML 中：
 * - 仅替换非 `<script>`/`<style>`/`<textarea>` 上下文中的 `{target}`，并对 URL 做 HTML 属性转义；
 * - 避免运营模板内联脚本被注入非预期字符串。
 */
export function injectTargetIntoMiddlewareHtml(html: string, checkedTargetUrl: string): string {
  const safeTarget = escapeHtmlAttr(checkedTargetUrl);
  const blockedTagPattern = /<(script|style|textarea)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
  let result = "";
  let lastIndex = 0;
  for (const match of html.matchAll(blockedTagPattern)) {
    const idx = match.index ?? 0;
    result += html.slice(lastIndex, idx).replaceAll("{target}", safeTarget);
    result += match[0];
    lastIndex = idx + match[0].length;
  }
  result += html.slice(lastIndex).replaceAll("{target}", safeTarget);
  return result;
}

function renderBlockedTargetResponse(reason: string): Response {
  return new Response(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>Invalid Redirect Target</title></head><body><p>Redirect blocked: ${escapeHtmlAttr(reason)}</p></body></html>`,
    { status: 400, headers: SECURITY_HEADERS },
  );
}

/**
 * 按选中的 A/B 中间件变体形态渲染响应：
 * - 先验安全：任何形态执行前均强制执行 `validateMiddlewareTarget(rawTarget, allowedHosts)`；
 * - 支持 `redirect_302` / `landing_page` / `action` / `hosted_jump`。
 */
export function renderMiddlewareVariantResponse(
  variant: MiddlewareVariant,
  rawTarget: string | null | undefined,
  allowedHosts: readonly string[] = [],
  resolvedLandingHtml?: string | null,
): Response {
  const checked = validateMiddlewareTarget(rawTarget, allowedHosts);
  if (!checked.ok) return renderBlockedTargetResponse(checked.reason);

  if (variant.mode === "redirect_302") {
    return new Response(null, {
      status: 302,
      headers: {
        "Cache-Control": "private, no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        Location: checked.url,
      },
    });
  }

  if (variant.mode === "action") {
    const action = variant.actionType ?? "show_404";
    if (action === "show_404") {
      return new Response(JSON.stringify({ ok: false, status: 404 }), {
        status: 404,
        headers: { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8" },
      });
    }
    if (action === "do_nothing") {
      return new Response(null, {
        status: 200,
        headers: {
          "Cache-Control": "private, no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    if (action === "show_html") {
      return new Response(injectTargetIntoMiddlewareHtml(variant.actionPayload ?? "", checked.url), {
        status: 200,
        headers: SECURITY_HEADERS,
      });
    }
    return new Response(variant.actionPayload ?? "", {
      status: 200,
      headers: { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  if (variant.mode === "landing_page") {
    const rawHtml = resolvedLandingHtml ?? variant.html ?? "";
    if (rawHtml.trim()) {
      return new Response(injectTargetIntoMiddlewareHtml(rawHtml, checked.url), {
        status: 200,
        headers: SECURITY_HEADERS,
      });
    }
  }

  return renderHostedMiddlewareResponse(checked.url, allowedHosts);
}
