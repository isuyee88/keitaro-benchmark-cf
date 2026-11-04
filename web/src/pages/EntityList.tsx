import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";

import { entityConfig, listEntities, type EntityName } from "../lib/entities";

export default function EntityList({ name }: { name: EntityName }) {
  const config = entityConfig(name);
  const q = useQuery({ queryKey: ["entities", name], queryFn: () => listEntities(name) });

  return (
    <section className="space-y-6">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{config.title}</h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">{config.singular} 列表（最多 100 条）。</p>
        </div>
        <Link
          to={`${config.path}/new`}
          className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 dark:bg-slate-100 dark:text-slate-900"
        >
          新建
        </Link>
      </header>

      {q.isLoading && <p className="text-sm text-slate-500">加载中…</p>}
      {q.error && (
        <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          加载失败：{(q.error as Error).message}
        </p>
      )}

      {!q.error && (
        <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
          <table data-testid="entity-table" className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
            <thead className="bg-slate-50 dark:bg-slate-900">
              <tr>
                {config.listColumns.map((col) => (
                  <th key={col} scope="col" className="px-3 py-2 text-left font-medium">
                    {config.fields.find((f) => f.key === col)?.label ?? col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(q.data ?? []).map((row) => (
                <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-900/60">
                  {config.listColumns.map((col, i) => (
                    <td key={col} className="px-3 py-2">
                      {i === 0 ? (
                        <Link className="font-medium text-blue-600 hover:underline dark:text-blue-400" to={`${config.path}/${row.id}`}>
                          {String(row[col] ?? "—")}
                        </Link>
                      ) : (
                        <span className="font-mono text-xs">{String(row[col] ?? "—")}</span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {!q.isLoading && (q.data ?? []).length === 0 && (
            <p className="p-6 text-center text-sm text-slate-400">暂无数据，点击「新建」创建第一条。</p>
          )}
        </div>
      )}
    </section>
  );
}
