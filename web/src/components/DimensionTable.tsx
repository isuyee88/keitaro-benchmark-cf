import type { DimensionRow } from "../lib/report";

interface Props {
  rows: DimensionRow[];
  dimensionLabel: string;
}

export default function DimensionTable({ rows, dimensionLabel }: Props) {
  if (rows.length === 0) {
    return null;
  }

  return (
    <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
      <table className="min-w-full text-sm">
        <thead className="bg-slate-100 text-left text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-900 dark:text-slate-400">
          <tr>
            <th className="px-3 py-2">{dimensionLabel}</th>
            <th className="px-3 py-2 text-right">Clicks</th>
            <th className="px-3 py-2 text-right">Uniques</th>
            <th className="px-3 py-2 text-right">Click / Unique</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
          {rows.map((r) => (
            <tr key={r.name} className="hover:bg-slate-50 dark:hover:bg-slate-900/60">
              <td className="max-w-[28rem] truncate px-3 py-2 font-medium">{r.name}</td>
              <td className="px-3 py-2 text-right tabular-nums">{r.clicks.toLocaleString()}</td>
              <td className="px-3 py-2 text-right tabular-nums">{r.uniques.toLocaleString()}</td>
              <td className="px-3 py-2 text-right tabular-nums text-slate-500">
                {r.uniques > 0 ? (r.clicks / r.uniques).toFixed(2) : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
