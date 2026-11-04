import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "react-router";

import {
  createEntity,
  createTrackingLink,
  deleteEntity,
  entityConfig,
  fieldValue,
  getEntity,
  rowToForm,
  updateEntity,
  type EntityName,
} from "../lib/entities";

export default function EntityEditor({ name }: { name: EntityName }) {
  const config = entityConfig(name);
  const { id } = useParams();
  // /offers/new 是静态路由，没有 :id 参数 → 缺 id 即新建。
  const isNew = !id || id === "new";
  const navigate = useNavigate();
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ["entity", name, id],
    queryFn: () => getEntity(name, id!),
    enabled: !isNew,
  });

  const [form, setForm] = useState<Record<string, string | number>>(() => rowToForm(config));
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (q.data) setForm(rowToForm(config, q.data));
  }, [q.data, config]);

  const body = () => {
    const out: Record<string, unknown> = {};
    for (const f of config.fields) out[f.key] = fieldValue(f, form[f.key] ?? "");
    return out;
  };

  const save = useMutation({
    mutationFn: () => (isNew ? createEntity(name, body()) : updateEntity(name, id!, body())),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["entities", name] });
      navigate(config.path);
    },
  });

  const remove = useMutation({
    mutationFn: () => deleteEntity(name, id!),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["entities", name] });
      navigate(config.path);
    },
  });

  const tracking = useMutation({
    mutationFn: () => createTrackingLink(id!, String(form.default_offer_id ?? "") || undefined),
  });

  const err = q.error ?? save.error ?? remove.error;

  return (
    <section className="space-y-6">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">
            {isNew ? `新建 ${config.singular}` : `${config.singular} 编辑器`}
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {isNew ? "提交后返回列表。" : `ID: ${id}`}
          </p>
        </div>
        <Link className="text-sm font-medium text-blue-600 hover:underline dark:text-blue-400" to={config.path}>
          返回列表
        </Link>
      </header>

      {err && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
          {(err as Error).message}
        </p>
      )}

      {!isNew && q.isLoading ? (
        <p className="text-sm text-slate-500">加载中…</p>
      ) : (
        <form
          data-testid="entity-form"
          className="max-w-2xl space-y-4 rounded-xl border border-slate-200 p-6 dark:border-slate-800"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate();
          }}
        >
          {config.fields.map((f) => (
            <label key={f.key} className="block space-y-1 text-sm">
              <span className="font-medium">{f.label}</span>
              {f.type === "textarea" ? (
                <textarea
                  aria-label={f.label}
                  rows={4}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                  value={String(form[f.key] ?? "")}
                  onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                />
              ) : f.type === "select" ? (
                <select
                  aria-label={f.label}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900"
                  value={String(form[f.key] ?? "")}
                  onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                >
                  {(f.options ?? []).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : f.type === "checkbox" ? (
                <input
                  type="checkbox"
                  aria-label={f.label}
                  checked={Number(form[f.key]) === 1}
                  onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.checked ? 1 : 0 }))}
                />
              ) : (
                <input
                  aria-label={f.label}
                  type={f.type === "number" ? "number" : "text"}
                  required={f.required}
                  placeholder={f.placeholder}
                  className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 dark:border-slate-700 dark:bg-slate-900"
                  value={String(form[f.key] ?? "")}
                  onChange={(e) => setForm((s) => ({ ...s, [f.key]: e.target.value }))}
                />
              )}
            </label>
          ))}

          <div className="flex items-center gap-3 pt-2">
            <button
              type="submit"
              disabled={save.isPending}
              className="rounded-md bg-slate-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-slate-700 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900"
            >
              {save.isPending ? "保存中…" : "保存"}
            </button>
            {!isNew && (
              <button
                type="button"
                disabled={remove.isPending}
                onClick={() => {
                  if (window.confirm(`确认删除该 ${config.singular}？`)) remove.mutate();
                }}
                className="rounded-md border border-red-300 px-3 py-1.5 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950"
              >
                删除
              </button>
            )}
          </div>
        </form>
      )}

      {name === "campaigns" && !isNew && (
        <section data-testid="tracking-link-panel" className="max-w-2xl space-y-3 rounded-xl border border-slate-200 p-6 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold">跟踪链接</h2>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-300">
              链接可复用：每次点击都会生成新的 clickId，并作为 <code>subid</code> 传给 Offer。
            </p>
          </div>
          <button
            type="button"
            data-testid="tracking-link-button"
            disabled={tracking.isPending}
            onClick={() => {
              setCopied(false);
              tracking.mutate();
            }}
            className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {tracking.isPending ? "生成中…" : "生成跟踪链接"}
          </button>
          {tracking.error && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {(tracking.error as Error).message}
            </p>
          )}
          {tracking.data && (
            <div className="flex items-center gap-2">
              <input
                readOnly
                data-testid="tracking-link-url"
                aria-label="跟踪链接"
                value={tracking.data.url}
                className="min-w-0 flex-1 rounded-md border border-slate-300 bg-slate-50 px-3 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-900"
                onFocus={(e) => e.currentTarget.select()}
              />
              <button
                type="button"
                className="rounded-md border border-slate-300 px-3 py-1.5 text-sm dark:border-slate-700"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(tracking.data!.url);
                    setCopied(true);
                  } catch {
                    setCopied(false);
                  }
                }}
              >
                {copied ? "已复制" : "复制"}
              </button>
            </div>
          )}
        </section>
      )}
    </section>
  );
}
