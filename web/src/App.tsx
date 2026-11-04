import { useQuery } from "@tanstack/react-query";

// FE0 最小壳：验证 Vite 构建、SPA fallback、Worker 同源 /api 调用三条链路。
// FE1 起替换为 AppShell + React Router 路由表。

interface HealthResponse {
  status: string;
  version: string;
  ts: string;
  db?: string;
}

async function fetchHealth(): Promise<HealthResponse> {
  const res = await fetch("/api/health", { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`/api/health ${res.status}`);
  return (await res.json()) as HealthResponse;
}

export default function App() {
  const { data, error, isLoading } = useQuery({
    queryKey: ["health"],
    queryFn: fetchHealth,
  });

  const tone = error
    ? "border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200"
    : isLoading
      ? "border-slate-300 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
      : "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200";

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 p-8">
      <header className="space-y-1">
        <p className="text-sm font-medium tracking-wide text-slate-500 dark:text-slate-400">
          Cloudflare Workers · D1 · Analytics Engine
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">keitaro-benchmark-cf</h1>
        <p className="text-slate-600 dark:text-slate-300">
          前端工具链已就位（FE0）。管理面板将在 FE1–FE4 逐步接入。
        </p>
      </header>

      <section className={`rounded-xl border p-4 text-sm ${tone}`} aria-live="polite">
        {isLoading && <span>正在探测 /api/health…</span>}
        {error && <span>健康检查失败：{error.message}</span>}
        {data && (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
            <dt className="font-medium">status</dt>
            <dd>{data.status}</dd>
            <dt className="font-medium">version</dt>
            <dd>{data.version}</dd>
            <dt className="font-medium">db</dt>
            <dd>{data.db ?? "n/a"}</dd>
            <dt className="font-medium">ts</dt>
            <dd className="truncate">{data.ts}</dd>
          </dl>
        )}
      </section>
    </main>
  );
}
