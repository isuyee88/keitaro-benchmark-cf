import { useQuery } from "@tanstack/react-query";

import { fetchHealth } from "../lib/health";
import { fetchMe } from "../lib/session";

function formatExp(exp: number | undefined): string {
  if (!exp) return "—";
  const ms = exp * 1000;
  if (ms <= Date.now()) return "已过期（下次请求将要求重新登录）";
  return new Date(ms).toLocaleString();
}

export default function Settings() {
  const health = useQuery({ queryKey: ["health"], queryFn: fetchHealth });
  const me = useQuery({ queryKey: ["me"], queryFn: fetchMe, retry: false });

  const cards: Array<{ label: string; value: string; testId: string }> = [
    { label: "环境", value: health.data?.environment ?? "—", testId: "settings-environment" },
    { label: "健康状态", value: health.data?.status ?? (health.isLoading ? "检查中…" : "—"), testId: "settings-health" },
    { label: "DB schema", value: health.data?.db ?? "—", testId: "settings-db" },
    { label: "应用版本", value: health.data?.version ?? "—", testId: "settings-version" },
    { label: "会话主体", value: me.data?.sub ?? (me.isLoading ? "检查中…" : "—"), testId: "settings-sub" },
    { label: "会话过期", value: formatExp(me.data?.exp), testId: "settings-exp" },
  ];

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          运行时与当前会话的可验证状态。这里不展示 secret / token 原文。
        </p>
      </header>

      {(health.error || me.error) && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300">
          {health.error ? `健康探针失败：${(health.error as Error).message}` : `会话自检失败：${(me.error as Error).message}`}
        </p>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map((card) => (
          <article
            key={card.label}
            className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900"
          >
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {card.label}
            </p>
            <p data-testid={card.testId} className="mt-2 break-words text-lg font-semibold">
              {card.value}
            </p>
          </article>
        ))}
      </div>

      <section className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="text-sm font-semibold">缓存与 SSR 状态</h2>
        <ul className="mt-2 space-y-1 text-sm text-slate-600 dark:text-slate-300">
          <li>L1 浏览器缓存：已启用（静态指纹资源 1 年；报表/汇总短 TTL；实时与鉴权路径 no-store）。</li>
          <li>L2 边缘缓存：响应已写 s-maxage，但 Workers Caching / Tiered Cache 未启用（需自定义域与账单门禁）。</li>
          <li>SSR：未实施；触发门与 5-PR 迁移路径见 docs/perf-ssr-plan.md。</li>
        </ul>
      </section>
    </section>
  );
}
