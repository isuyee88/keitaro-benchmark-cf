import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";

import { isAuthenticated, login, LoginError, type LoginFailure, type LoginResponse } from "../lib/auth";
import { assetSrc, useBranding } from "../lib/branding";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { loginReturnTarget } from "../lib/login-return";
import { recordSessionExpiry } from "../lib/session-expiry";

function recordExpiry(res: LoginResponse): void {
  if (res.expires_in > 0) recordSessionExpiry(res.expires_in);
}

export default function Login() {
  const { t } = useTranslation();
  const branding = useBranding();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<LoginFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  // 凭据/请求错误与具体字段关联；网络/服务不可用是表单级错误，不把输入标成 invalid。
  const fieldError = error === "credentials" || error === "invalidRequest";
  const authenticated = isAuthenticated();

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await login(username, password);
      recordExpiry(res);
      navigate(loginReturnTarget(params.get("next"), location.hash), { replace: true });
    } catch (err) {
      setError(err instanceof LoginError ? err.reason : "unavailable");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 bg-[var(--tc-surface)] p-8 text-[var(--tc-text)]">
      <div className="absolute right-4 top-4">
        <LanguageSwitcher variant="surface" />
      </div>
      {branding.logo && (
        <img
          src={assetSrc(branding.logo)}
          alt="Traffic Console"
          data-testid="login-brand-logo"
          className="max-h-12 self-start object-contain"
        />
      )}
      <h1 className="page-title">{t("login.title", { defaultValue: "Admin Login" })}</h1>
      <p className="text-sm text-[var(--tc-muted)]">{t("login.description")}</p>
      <form
        onSubmit={onSubmit}
        aria-busy={busy}
        className="space-y-4 rounded-xl border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-6"
      >
        <div className="space-y-1 text-sm">
          <label htmlFor="login-username" className="block font-medium text-[var(--tc-text)]">
            {t("login.username", { defaultValue: "Username" })}
          </label>
          <input
            id="login-username"
            name="username"
            aria-label={t("login.username", { defaultValue: "Username" })}
            aria-invalid={fieldError || undefined}
            aria-describedby={error ? "login-error" : undefined}
            autoComplete="username"
            className="tc-input w-full"
            value={username}
            onChange={(e) => {
              setUsername(e.target.value);
              if (error) setError(null);
            }}
            disabled={busy}
            required
          />
        </div>
        <div className="space-y-1 text-sm">
          <label htmlFor="login-password" className="block font-medium text-[var(--tc-text)]">
            {t("login.password", { defaultValue: "Password" })}
          </label>
          <div className="relative">
            <input
              id="login-password"
              name="password"
              aria-label={t("login.password", { defaultValue: "Password" })}
              aria-invalid={fieldError || undefined}
              aria-describedby={error ? "login-error" : undefined}
              type={showPassword ? "text" : "password"}
              autoComplete="current-password"
              className="tc-input w-full pr-28"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (error) setError(null);
              }}
              disabled={busy}
              required
            />
            <button
              type="button"
              aria-label={showPassword ? t("login.hidePassword") : t("login.showPassword")}
              aria-pressed={showPassword}
              aria-controls="login-password"
              onClick={() => setShowPassword((visible) => !visible)}
              disabled={busy}
              className="absolute inset-y-0 right-0 px-3 text-sm font-medium text-[var(--tc-link)] hover:underline disabled:cursor-not-allowed disabled:opacity-50"
            >
              {showPassword ? t("login.hidePassword") : t("login.showPassword")}
            </button>
          </div>
        </div>
        {error && (
          <p
            id="login-error"
            role="alert"
            className="rounded-md bg-[var(--tc-danger-bg)] p-2 text-sm text-[var(--tc-neg)]"
          >
            {t(`login.error.${error}`)}
          </p>
        )}
        <button type="submit" disabled={busy} className="tc-btn tc-btn-primary w-full font-medium disabled:opacity-50">
          {busy ? t("login.submitting", { defaultValue: "Signing in…" }) : t("login.submit", { defaultValue: "Login" })}
        </button>
      </form>
      {/* 未登录时 `/` 会被路由守卫送回登录页，属于死链；仅已有会话时展示返回入口。 */}
      {authenticated && (
        <Link className="tc-link text-sm font-medium" to="/">
          {t("login.backToDashboard")}
        </Link>
      )}
    </main>
  );
}
