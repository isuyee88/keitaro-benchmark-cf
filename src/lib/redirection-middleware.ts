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
