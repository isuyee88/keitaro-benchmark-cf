// session-renewer.ts —— #680：到期前静默续期。集中注册一次，避免各页重复 setInterval。
// 与吊销语义（#666 A3）正交：/refresh 受 requireAdmin + token_version 比对保护，
// 吊销后 refresh 也 401；apiFetch 的 401s 处理会清 token 并跳登录。失败不清 token、不登出。
import { getToken } from "./auth";
import { refreshSession } from "./session";
import { sessionExpirySeconds, setTokenAndExpiry } from "./session-expiry";

const REFRESH_MARGIN_SECONDS = 30 * 60;
const REFRESH_RETRY_MS = 2 * 60 * 1000;

let renewing = false;
function renewIfDue(force = false): void {
  const token = getToken();
  if (!token) return;
  const exp = sessionExpirySeconds();
  if (exp === undefined) return;
  const now = Date.now() / 1000;
  if (!force && now >= exp - REFRESH_MARGIN_SECONDS) return; // 未到窗口
  if (now >= exp) return; // 已过期由业务 401 兜底，不再试图续
  if (renewing) return;
  renewing = true;
  refreshSession()
    .then((result) => {
      const nextExp = Math.floor(Date.now() / 1000 + (result.expires_in ?? 0));
      setTokenAndExpiry(result.token, nextExp);
    })
    .catch(() => {
      // 吊销/网络失败：不清 token 不登出，后续业务 401 处理。
    })
    .finally(() => {
      renewing = false;
    });
}

let installed = false;
export function installSessionRenewer(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const run = () => {
    if (document.visibilityState === "visible") renewIfDue();
  };
  run();
  const iv = setInterval(run, REFRESH_RETRY_MS); // 周期兜底
  window.addEventListener("focus", run);
  window.addEventListener("visibilitychange", run);
  // 进程生命周期内持续；非 SPA 卸载自然停止。
  void iv;
}
