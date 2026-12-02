// session-expiry.ts —— #680 会话到期撮存取。与 auth.ts（token 本体）分开，避免 auth 被深层引用时增依赖。
import { setToken } from "./auth";

const EXPIRY_KEY = "admin.token.exp";

export function sessionExpirySeconds(): number | undefined {
  try {
    const raw = localStorage.getItem(EXPIRY_KEY);
    if (!raw) return undefined;
    const v = Number(raw);
    return Number.isFinite(v) && v > 0 ? v : undefined;
  } catch {
    return undefined;
  }
}

/** 写 token + 过期撮；expSeconds 为 undefined 时移除过期记录（旧 token 无 exp 的场景）。 */
export function setTokenAndExpiry(token: string, expSeconds?: number): void {
  setToken(token);
  try {
    if (expSeconds === undefined) localStorage.removeItem(EXPIRY_KEY);
    else localStorage.setItem(EXPIRY_KEY, String(expSeconds));
  } catch {
    /* 隐私模式忽略 */
  }
}

/** 登录成功后记录到期撮（login 返回 expires_in）。 */
export function recordSessionExpiry(expiresInSeconds: number): void {
  try {
    const exp = Math.floor(Date.now() / 1000 + expiresInSeconds);
    localStorage.setItem(EXPIRY_KEY, String(exp));
  } catch {
    /* ignore */
  }
}

/** 登出时清除到期撮（与 clearToken 配套）。 */
export function clearSessionExpiry(): void {
  try {
    localStorage.removeItem(EXPIRY_KEY);
  } catch {
    /* ignore */
  }
}
