import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";

import { login, LoginError, type LoginFailure, type LoginResponse } from "../lib/auth";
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
  const [error, setError] = useState<LoginFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();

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
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-8">
      <div className="absolute right-4 top-4">
        <LanguageSwitcher />
      </div>
      {branding.logo && (
        <img
          src={assetSrc(branding.logo)}
          alt="Traffic Console"
          data-testid="login-brand-logo"
          className="max-h-12 self-start object-contain"
        />
      )}
      <h1 className="page-title">{t("_7")}</h1>
      <p className="text-sm text-slate-600 dark:text-slate-300">{t("login.description")}</p>
      <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-slate-200 p-6 dark:border-slate-700">
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t("_8")}</span>
          <input
            aria-label={t("_8")}
            autoComplete="username"
            className="w-full rounded-md border border-slate-300 bg-[var(--tc-surface)] px-3 py-2 dark:border-slate-700 dark:bg-slate-900"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">{t("_9")}</span>
          <input
            aria-label={t("_9")}
            type="password"
            autoComplete="current-password"
            className="w-full rounded-md border border-slate-300 bg-[var(--tc-surface)] px-3 py-2 dark:border-slate-700 dark:bg-slate-900"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && (
          <p role="alert" className="rounded-md bg-[var(--tc-danger-bg)] p-2 text-sm text-[var(--tc-neg)]">
            {t(`login.error.${error}`)}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-[var(--tc-text-invert)] hover:bg-slate-700 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900"
        >
          {busy ? t("_11") : t("_12")}
        </button>
      </form>
      <Link className="text-sm font-medium text-blue-600 hover:underline dark:text-blue-400" to="/">
        {t("login.backToDashboard")}
      </Link>
    </main>
  );
}
