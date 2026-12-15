// CustomMetrics.tsx —— Settings → Custom metrics（列表 + Add new 弹层，CRUD 即时保存）。
import { useState } from "react";
import type { DataTableColumn } from "mantine-datatable";

import Modal from "../../components/Modal";
import ConfirmDialog from "../../components/ConfirmDialog";
import TcDataTable from "../../components/TcDataTable";
import { newId, type CustomMetric } from "../../lib/settings";
import { CUSTOM_METRIC_FIELDS, CUSTOM_METRIC_MAX_LENGTH } from "../../../../shared/custom-metrics";
import { validateCustomMetricDraft } from "../../lib/custom-metric-form";
import { SettingsShell } from "./SettingsShell";

const EMPTY: CustomMetric = { id: "", name: "", formula: "", format: "number", decimals: 2, highlighting: [] };

export default function CustomMetrics({
  initial,
  persist,
  saving,
  error,
}: {
  initial: CustomMetric[];
  persist: (items: CustomMetric[]) => Promise<boolean> | void;
  saving: boolean;
  error?: string | null;
}) {
  const [items, setItems] = useState(initial);
  const [editing, setEditing] = useState<CustomMetric | null>(null);
  const [pendingDelete, setPendingDelete] = useState<CustomMetric | null>(null);
  const [draft, setDraft] = useState<CustomMetric>(EMPTY);
  const [touched, setTouched] = useState({ name: false, formula: false, decimals: false });

  // #84：props 变化重置列表用渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setItems(initial);
  }

  // #14/#1547：与服务端 PUT 校验同源（shared/custom-metrics.ts + 字段边界）；提示与 Save 禁用一致。
  const validation = validateCustomMetricDraft({
    name: draft.name,
    formula: draft.formula,
    decimals: draft.decimals,
    highlighting: draft.highlighting,
  });
  const showNameError = (touched.name || touched.formula || touched.decimals) && validation.nameError;
  const showFormulaError = Boolean(validation.formulaError) && (touched.formula || draft.formula.trim().length > 0);
  const showDecimalsError = touched.decimals && validation.decimalsError;

  const openNew = () => {
    setDraft({ ...EMPTY, id: newId("metric") });
    setTouched({ name: false, formula: false, decimals: false });
    setEditing({ ...EMPTY });
  };
  const openEdit = (item: CustomMetric) => {
    setDraft({ ...item, highlighting: item.highlighting.map((r) => ({ ...r })) });
    setTouched({ name: false, formula: false, decimals: false });
    setEditing(item);
  };
  const commit = async () => {
    if (!validation.canSave) return;
    const nextItem = { ...draft, name: draft.name.trim(), formula: draft.formula.trim() };
    const next = items.some((i) => i.id === draft.id)
      ? items.map((i) => (i.id === draft.id ? nextItem : i))
      : [...items, nextItem];
    const ok = await persist(next);
    if (ok !== false) {
      setItems(next);
      setEditing(null);
    }
  };
  const remove = (item: CustomMetric) => {
    setPendingDelete(item);
  };

  return (
    <SettingsShell
      title="Custom metrics"
      help="How to work with custom metrics?"
      helpTopic="custom-metrics"
      error={error}
      wide
    >
      <button type="button" className="tc-btn tc-btn-primary" onClick={openNew} data-testid="custom-metric-add">
        Add new
      </button>

      <div className="mt-3" data-testid="custom-metrics-table">
        <TcDataTable<CustomMetric>
          rows={items}
          getKey={(item) => item.id}
          emptyText="No data"
          resizableColumns
          storeColumnsKey="custom-metrics.columns.v1"
          columnToggleKey="custom-metrics.columns-visible.v1"
          columns={
            [
              { accessor: "id", title: "ID", width: 80 },
              {
                accessor: "name",
                title: "Name",
                render: (item) => (
                  <button type="button" className="tc-link" onClick={() => openEdit(item)}>
                    {item.name}
                  </button>
                ),
              },
              { accessor: "formula", title: "Formula" },
              { accessor: "format", title: "Format", width: 120 },
              { accessor: "decimals", title: "Decimals", width: 100 },
              {
                accessor: "highlighting",
                title: "Highlighting",
                width: 130,
                // #48：规则摘要（neg=红/pos=绿）；空 = 无高亮。
                render: (item) => (
                  <span className="text-xs text-[var(--tc-muted)]">
                    {item.highlighting.length === 0
                      ? "—"
                      : item.highlighting
                          .map((r) => `${r.tone === "neg" ? "red" : "green"} ${r.op} ${r.threshold}`)
                          .join("; ")}
                  </span>
                ),
              },
              {
                accessor: "__actions",
                title: "",
                width: 60,
                render: (item) => (
                  <button
                    type="button"
                    className="tc-link"
                    onClick={() => remove(item)}
                    aria-label={`删除 ${item.name}`}
                  >
                    Delete
                  </button>
                ),
              },
            ] satisfies DataTableColumn<CustomMetric>[]
          }
        />
      </div>

      {editing && (
        <Modal title="Custom metric" width={500} onClose={() => setEditing(null)}>
          <div className="space-y-4">
            <label className="block text-sm">
              <span className="mb-1 block">Name</span>
              <input
                className="tc-input w-full"
                aria-label="Name"
                aria-invalid={Boolean(showNameError)}
                value={draft.name}
                onChange={(e) => {
                  setTouched((t) => ({ ...t, name: true }));
                  setDraft({ ...draft, name: e.target.value });
                }}
              />
              {showNameError && (
                <span
                  role="alert"
                  data-testid="custom-metric-name-error"
                  className="mt-1 block text-xs text-[var(--tc-neg)]"
                >
                  {showNameError}
                </span>
              )}
            </label>
            <label className="block text-sm">
              <span className="mb-1 block">Formula</span>
              <input
                className="tc-input w-full"
                aria-label="Formula"
                placeholder="revenue / clicks"
                value={draft.formula}
                maxLength={CUSTOM_METRIC_MAX_LENGTH}
                aria-invalid={Boolean(showFormulaError)}
                onChange={(e) => {
                  setTouched((t) => ({ ...t, formula: true }));
                  setDraft({ ...draft, formula: e.target.value });
                }}
              />
              {showFormulaError ? (
                <span
                  className="mt-1 block text-xs text-[var(--tc-neg)]"
                  role="alert"
                  data-testid="custom-metric-formula-error"
                >
                  {validation.formulaError}
                </span>
              ) : (
                <span className="mt-1 block text-xs text-[var(--tc-text-muted)]">
                  Fields: {CUSTOM_METRIC_FIELDS.join(", ")} · operators: + - * / ( )
                </span>
              )}
            </label>
            <div className="grid grid-cols-2 gap-4">
              <label className="block text-sm">
                <span className="mb-1 block">Format</span>
                <select
                  className="tc-select w-full"
                  aria-label="Format"
                  value={draft.format}
                  onChange={(e) => setDraft({ ...draft, format: e.target.value as CustomMetric["format"] })}
                >
                  <option value="number">Number</option>
                  <option value="money">Money</option>
                  <option value="percent">Percent</option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="mb-1 block">Decimals</span>
                <input
                  type="number"
                  min={0}
                  max={6}
                  className="tc-input w-full"
                  aria-label="Decimals"
                  aria-invalid={Boolean(showDecimalsError)}
                  value={draft.decimals}
                  onChange={(e) => {
                    setTouched((t) => ({ ...t, decimals: true }));
                    setDraft({ ...draft, decimals: Number(e.target.value) });
                  }}
                />
                {showDecimalsError && (
                  <span
                    role="alert"
                    data-testid="custom-metric-decimals-error"
                    className="mt-1 block text-xs text-[var(--tc-neg)]"
                  >
                    {showDecimalsError}
                  </span>
                )}
              </label>
            </div>
            {/* #48 Highlighting：≤2 条规则（操作符+阈值+色调），叠加 ▲▼ 符号不以色为唯一通道。 */}
            <fieldset className="space-y-2">
              <legend className="block text-sm">Highlighting</legend>
              {draft.highlighting.map((rule, i) => (
                <div key={i} className="flex items-center gap-2" data-testid={`highlight-rule-${i}`}>
                  <select
                    className="tc-select w-[70px]"
                    aria-label={`Rule ${i + 1} operator`}
                    value={rule.op}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        highlighting: draft.highlighting.map((r, idx) =>
                          idx === i ? { ...r, op: e.target.value as typeof r.op } : r,
                        ),
                      })
                    }
                  >
                    <option value="<">&lt;</option>
                    <option value="<=">&lt;=</option>
                    <option value=">">&gt;</option>
                    <option value=">=">&gt;=</option>
                  </select>
                  <input
                    type="number"
                    className="tc-input w-[110px]"
                    aria-label={`Rule ${i + 1} threshold`}
                    value={rule.threshold}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        highlighting: draft.highlighting.map((r, idx) =>
                          idx === i ? { ...r, threshold: Number(e.target.value) } : r,
                        ),
                      })
                    }
                  />
                  <select
                    className="tc-select w-[90px]"
                    aria-label={`Rule ${i + 1} tone`}
                    value={rule.tone}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        highlighting: draft.highlighting.map((r, idx) =>
                          idx === i ? { ...r, tone: e.target.value as typeof r.tone } : r,
                        ),
                      })
                    }
                  >
                    <option value="neg">Red</option>
                    <option value="pos">Green</option>
                  </select>
                  <button
                    type="button"
                    className="tc-link"
                    aria-label={`Remove rule ${i + 1}`}
                    onClick={() =>
                      setDraft({ ...draft, highlighting: draft.highlighting.filter((_, idx) => idx !== i) })
                    }
                  >
                    ✕
                  </button>
                </div>
              ))}
              {draft.highlighting.length < 2 && (
                <button
                  type="button"
                  className="tc-btn"
                  data-testid="highlight-rule-add"
                  onClick={() =>
                    setDraft({
                      ...draft,
                      highlighting: [...draft.highlighting, { op: "<", threshold: 0, tone: "neg" }],
                    })
                  }
                >
                  Add rule
                </button>
              )}
              {validation.highlightingError && (
                <span
                  role="alert"
                  data-testid="custom-metric-highlighting-error"
                  className="block text-xs text-[var(--tc-neg)]"
                >
                  {validation.highlightingError}
                </span>
              )}
            </fieldset>
            <p className="text-xs text-[var(--tc-text-muted)]">
              Columns using this formula appear in Report → column picker. Formulas are evaluated per report row.
            </p>
            {error && (
              <p
                role="alert"
                data-testid="custom-metric-save-error"
                className="rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-2 text-sm text-[var(--tc-neg)]"
              >
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className="tc-btn" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="tc-btn tc-btn-primary"
                onClick={() => void commit()}
                disabled={saving || !validation.canSave}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </Modal>
      )}
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete custom metric"
        message={pendingDelete ? `Delete custom metric "${pendingDelete.name}"?` : ""}
        confirmLabel="Delete"
        tone="danger"
        busy={saving}
        onCancel={() => setPendingDelete(null)}
        onConfirm={async () => {
          if (!pendingDelete) return;
          const next = items.filter((i) => i.id !== pendingDelete.id);
          const ok = await persist(next);
          if (ok !== false) setItems(next);
          setPendingDelete(null);
        }}
      />
    </SettingsShell>
  );
}
