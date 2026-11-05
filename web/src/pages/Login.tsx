import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";

import { login } from "../lib/auth";
import { assetSrc, useBranding } from "../lib/branding";

export default function Login() {
  const branding = useBranding();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [params] = useSearchParams();
  const navigate = useNavigate();

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(username, password);
      const next = params.get("next");
      navigate(next && next.startsWith("/") ? next : "/", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "登录失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-8">
      {branding.logo && (
        <img
          src={assetSrc(branding.logo)}
          alt="Traffic Console"
          data-testid="login-brand-logo"
          className="max-h-12 self-start object-contain"
        />
      )}
      <h1 className="page-title">管理员登录</h1>
      <p className="text-sm text-slate-600 dark:text-slate-300">
        使用管理员凭据换取 JWT（12 小时有效）。所有 /api/admin/* 请求必须携带 Bearer token。
      </p>
      <form onSubmit={onSubmit} className="space-y-4 rounded-xl border border-slate-200 p-6 dark:border-slate-700">
        <label className="block space-y-1 text-sm">
          <span className="font-medium">用户名</span>
          <input
            aria-label="用户名"
            autoComplete="username"
            className="w-full rounded-md border border-slate-300 bg-[var(--tc-surface)] px-3 py-2 dark:border-slate-700 dark:bg-slate-900"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="font-medium">密码</span>
          <input
            aria-label="密码"
            type="password"
            autoComplete="current-password"
            className="w-full rounded-md border border-slate-300 bg-[var(--tc-surface)] px-3 py-2 dark:border-slate-700 dark:bg-slate-900"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </label>
        {error && (
          <p role="alert" className="rounded-md bg-red-50 p-2 text-sm text-red-700 dark:bg-red-950 dark:text-red-300">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-[var(--tc-text-invert)] hover:bg-slate-700 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900"
        >
          {busy ? "登录中…" : "登录"}
        </button>
      </form>
      <Link className="text-sm font-medium text-blue-600 hover:underline dark:text-blue-400" to="/">
        返回 Dashboard
      </Link>
    </main>
  );
}
