// #680：仅在会话临近到期时尝试静默续期。续期失败后，由正常业务请求确认会话是否失效。
import { getToken } from "./auth";
import { refreshSession } from "./session";
import { sessionExpirySeconds, setTokenAndExpiry } from "./session-expiry";

const REFRESH_MARGIN_SECONDS = 30 * 60;
const REFRESH_RETRY_MS = 2 * 60 * 1000;

let renewing = false;
function renewIfDue(): void {
  const token = getToken();
  if (!token) return;
  const exp = sessionExpirySeconds();
  if (exp === undefined) return;
  const now = Date.now() / 1000;
  if (now < exp - REFRESH_MARGIN_SECONDS || now >= exp) return;
  if (renewing) return;
  renewing = true;
  refreshSession()
    .then((result) => {
      if (getToken() !== token) return;
      const nextExp = Math.floor(Date.now() / 1000 + result.expires_in);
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
  setInterval(run, REFRESH_RETRY_MS);
  window.addEventListener("focus", run);
  document.addEventListener("visibilitychange", run);
}
