import { useQuery } from "@tanstack/react-query";

import { fetchHealth } from "../lib/health";

export default function Dashboard() {
  const { data, error, isLoading } = useQuery({ queryKey: ["health"], queryFn: fetchHealth });

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          概览面板将在 FE2 接入报表聚合接口；当前先验证同源 API 与运行时状态。
        </p>
      </header>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[
          { label: "Clicks", value: "—", hint: "FE2 /api/report/over" },
          { label: "Uniques", value: "—", hint: "FE2 /api/report/over" },
          { label: "Conversions", value: "—", hint: "FE3 /api/admin/clicks" },
          { label: "Revenue", value: "—", hint: "FE2 聚合" },
        ].map((card) => (
          <article
            key={card.label}
            className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {card.label}
            </p>
            <p className="mt-2 text-2xl font-semibold tabular-nums">{card.value}</p>
            <p className="mt-1 text-[11px] text-slate-400">{card.hint}</p>
          </article>
        ))}
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-4 text-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-2 text-sm font-semibold">运行时健康</h2>
        {isLoading && <p className="text-slate-500">正在探测 /api/health…</p>}
        {error && <p className="text-red-600 dark:text-red-400">健康检查失败：{error.message}</p>}
        {data && (
          <dl className="grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-4">
            <dt className="font-medium text-slate-500">status</dt>
            <dd>{data.status}</dd>
            <dt className="font-medium text-slate-500">version</dt>
            <dd>{data.version}</dd>
            <dt className="font-medium text-slate-500">db</dt>
            <dd>{data.db ?? "n/a"}</dd>
            <dt className="font-medium text-slate-500">ts</dt>
            <dd className="truncate">{data.ts}</dd>
          </dl>
        )}
      </section>
    </section>
  );
}
