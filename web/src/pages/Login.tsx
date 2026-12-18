/**
 * @module web/src/pages/Login
 * Admin authentication page with username/password login and session expiry recording.
 */
import { lazy, Suspense, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { Button, PasswordInput, TextInput } from "@mantine/core";

import { isAuthenticated, login, LoginError, type LoginFailure, type LoginResponse } from "../lib/auth";
import { assetSrc, useBranding } from "../lib/branding";
import { LanguageSwitcher } from "../components/LanguageSwitcher";
import { loginReturnTarget } from "../lib/login-return";
import { recordSessionExpiry } from "../lib/session-expiry";

const TcMantineProvider = lazy(() => import("../components/TcMantineProvider"));

function recordExpiry(res: LoginResponse): void {
  if (res.expires_in > 0) recordSessionExpiry(res.expires_in);
}

/** Admin login page. */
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
    <Suspense fallback={null}>
      <TcMantineProvider>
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
            {/* Mantine v9 的 Input 会用 error/description 自动生成 aria-describedby，显式传入会被覆盖。 */}
            <TextInput
              id="login-username"
              name="username"
              label={t("login.username", { defaultValue: "Username" })}
              aria-label={t("login.username", { defaultValue: "Username" })}
              error={fieldError}
              description={fieldError ? <span className="sr-only">{t(`login.error.${error}`)}</span> : undefined}
              autoComplete="username"
              value={username}
              onChange={(e) => {
                setUsername(e.currentTarget.value);
                if (error) setError(null);
              }}
              disabled={busy}
              required
            />
            {/* 凭据错误作为 PasswordInput 的 error 节点渲染：error + errorProps.id 让 Mantine 生成
                aria-describedby="login-error"；PasswordInput 的内层 input 不自动带 aria-invalid，需显式传入。 */}
            <PasswordInput
              id="login-password"
              name="password"
              label={t("login.password", { defaultValue: "Password" })}
              aria-label={t("login.password", { defaultValue: "Password" })}
              error={
                fieldError ? (
                  <p role="alert" className="rounded-md bg-[var(--tc-danger-bg)] p-2 text-sm text-[var(--tc-neg)]">
                    {t(`login.error.${error}`)}
                  </p>
                ) : undefined
              }
              errorProps={{ id: "login-error" }}
              aria-invalid={fieldError || undefined}
              autoComplete="current-password"
              visible={showPassword}
              onVisibilityChange={setShowPassword}
              visibilityToggleButtonProps={{
                "aria-label": showPassword ? t("login.hidePassword") : t("login.showPassword"),
                "aria-pressed": showPassword,
                "aria-controls": "login-password",
                disabled: busy,
              }}
              value={password}
              onChange={(e) => {
                setPassword(e.currentTarget.value);
                if (error) setError(null);
              }}
              disabled={busy}
              required
            />
            {/* 非凭据类错误（限流/网络/服务不可用）是表单级提示，不标红凭据字段。 */}
            {error && !fieldError && (
              <p
                id="login-error"
                role="alert"
                className="rounded-md bg-[var(--tc-danger-bg)] p-2 text-sm text-[var(--tc-neg)]"
              >
                {t(`login.error.${error}`)}
              </p>
            )}
            <Button type="submit" disabled={busy} fullWidth>
              {busy
                ? t("login.submitting", { defaultValue: "Signing in…" })
                : t("login.submit", { defaultValue: "Login" })}
            </Button>
          </form>
          {/* 未登录时 `/` 会被路由守卫送回登录页，属于死链；仅已有会话时展示返回入口。 */}
          {authenticated && (
            <Link className="tc-link text-sm font-medium" to="/">
              {t("login.backToDashboard")}
            </Link>
          )}
        </main>
      </TcMantineProvider>
    </Suspense>
  );
}
