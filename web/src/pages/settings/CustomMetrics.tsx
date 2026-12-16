// CustomMetrics.tsx —— Settings → Custom metrics（列表 + Add new 弹层，CRUD 即时保存）。
import { useState } from "react";
import type { DataTableColumn } from "mantine-datatable";
import { useTranslation } from "react-i18next";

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
  const { t } = useTranslation();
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
  const validation = validateCustomMetricDraft(
    {
      name: draft.name,
      formula: draft.formula,
      decimals: draft.decimals,
      highlighting: draft.highlighting,
    },
    (key, defaultValue, values) => t(key, defaultValue, values ?? {}),
  );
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
      title={t("settings.customMetrics.title", { defaultValue: "Custom metrics" })}
      help={t("settings.customMetrics.help", { defaultValue: "How to work with custom metrics?" })}
      helpTopic="custom-metrics"
      error={error}
      wide
    >
      <button type="button" className="tc-btn tc-btn-primary" onClick={openNew} data-testid="custom-metric-add">
        {t("settings.customMetrics.addNew", { defaultValue: "Add new" })}
      </button>

      <div className="mt-3" data-testid="custom-metrics-table">
        <TcDataTable<CustomMetric>
          rows={items}
          getKey={(item) => item.id}
          emptyText={t("common.noData", { defaultValue: "No data" })}
          resizableColumns
          storeColumnsKey="custom-metrics.columns.v1"
          columnToggleKey="custom-metrics.columns-visible.v1"
          columns={
            [
              { accessor: "id", title: t("settings.customMetrics.colId", { defaultValue: "ID" }), width: 80 },
              {
                accessor: "name",
                title: t("settings.customMetrics.colName", { defaultValue: "Name" }),
                render: (item) => (
                  <button type="button" className="tc-link" onClick={() => openEdit(item)}>
                    {item.name}
                  </button>
                ),
              },
              { accessor: "formula", title: t("settings.customMetrics.colFormula", { defaultValue: "Formula" }) },
              {
                accessor: "format",
                title: t("settings.customMetrics.colFormat", { defaultValue: "Format" }),
                width: 120,
              },
              {
                accessor: "decimals",
                title: t("settings.customMetrics.colDecimals", { defaultValue: "Decimals" }),
                width: 100,
              },
              {
                accessor: "highlighting",
                title: t("settings.customMetrics.colHighlighting", { defaultValue: "Highlighting" }),
                width: 130,
                // #48：规则摘要（neg=红/pos=绿）；空 = 无高亮。
                render: (item) => (
                  <span className="text-xs text-[var(--tc-muted)]">
                    {item.highlighting.length === 0
                      ? "—"
                      : item.highlighting
                          .map(
                            (r) =>
                              `${r.tone === "neg" ? t("settings.customMetrics.red", { defaultValue: "Red" }) : t("settings.customMetrics.green", { defaultValue: "Green" })} ${r.op} ${r.threshold}`,
                          )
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
                    aria-label={t("settings.customMetrics.deleteAria", {
                      name: item.name,
                      defaultValue: `Delete ${item.name}`,
                    })}
                  >
                    {t("common.delete", { defaultValue: "Delete" })}
                  </button>
                ),
              },
            ] satisfies DataTableColumn<CustomMetric>[]
          }
        />
      </div>

      {editing && (
        <Modal
          title={t("settings.customMetrics.editTitle", { defaultValue: "Custom metric" })}
          width={500}
          onClose={() => setEditing(null)}
        >
          <div className="space-y-4">
            <label className="block text-sm">
              <span className="mb-1 block">{t("settings.customMetrics.name", { defaultValue: "Name" })}</span>
              <input
                className="tc-input w-full"
                aria-label={t("settings.customMetrics.name", { defaultValue: "Name" })}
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
              <span className="mb-1 block">{t("settings.customMetrics.formula", { defaultValue: "Formula" })}</span>
              <input
                className="tc-input w-full"
                aria-label={t("settings.customMetrics.formula", { defaultValue: "Formula" })}
                placeholder={t("settings.customMetrics.formulaPlaceholder", { defaultValue: "revenue / clicks" })}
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
                  {t("settings.customMetrics.fieldsHint", {
                    fields: CUSTOM_METRIC_FIELDS.join(", "),
                    defaultValue: `Fields: ${CUSTOM_METRIC_FIELDS.join(", ")} · operators: + - * / ( )`,
                  })}
                </span>
              )}
            </label>
            <div className="grid grid-cols-2 gap-4">
              <label className="block text-sm">
                <span className="mb-1 block">{t("settings.customMetrics.format", { defaultValue: "Format" })}</span>
                <select
                  className="tc-select w-full"
                  aria-label={t("settings.customMetrics.format", { defaultValue: "Format" })}
                  value={draft.format}
                  onChange={(e) => setDraft({ ...draft, format: e.target.value as CustomMetric["format"] })}
                >
                  <option value="number">{t("settings.customMetrics.formatNumber", { defaultValue: "Number" })}</option>
                  <option value="money">{t("settings.customMetrics.formatMoney", { defaultValue: "Money" })}</option>
                  <option value="percent">
                    {t("settings.customMetrics.formatPercent", { defaultValue: "Percent" })}
                  </option>
                </select>
              </label>
              <label className="block text-sm">
                <span className="mb-1 block">{t("settings.customMetrics.decimals", { defaultValue: "Decimals" })}</span>
                <input
                  type="number"
                  min={0}
                  max={6}
                  className="tc-input w-full"
                  aria-label={t("settings.customMetrics.decimals", { defaultValue: "Decimals" })}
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
              <legend className="block text-sm">
                {t("settings.customMetrics.highlighting", { defaultValue: "Highlighting" })}
              </legend>
              {draft.highlighting.map((rule, i) => (
                <div key={i} className="flex items-center gap-2" data-testid={`highlight-rule-${i}`}>
                  <select
                    className="tc-select w-[70px]"
                    aria-label={t("settings.customMetrics.ruleOperatorAria", {
                      n: i + 1,
                      defaultValue: `Rule ${i + 1} operator`,
                    })}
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
                    aria-label={t("settings.customMetrics.ruleThresholdAria", {
                      n: i + 1,
                      defaultValue: `Rule ${i + 1} threshold`,
                    })}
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
                    aria-label={t("settings.customMetrics.ruleToneAria", {
                      n: i + 1,
                      defaultValue: `Rule ${i + 1} tone`,
                    })}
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
                    <option value="neg">{t("settings.customMetrics.red", { defaultValue: "Red" })}</option>
                    <option value="pos">{t("settings.customMetrics.green", { defaultValue: "Green" })}</option>
                  </select>
                  <button
                    type="button"
                    className="tc-link"
                    aria-label={t("settings.customMetrics.ruleRemoveAria", {
                      n: i + 1,
                      defaultValue: `Remove rule ${i + 1}`,
                    })}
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
                  {t("settings.customMetrics.addRule", { defaultValue: "Add rule" })}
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
              {t("settings.customMetrics.note", {
                defaultValue:
                  "Columns using this formula appear in Report → column picker. Formulas are evaluated per report row.",
              })}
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
                {t("common.cancel", { defaultValue: "Cancel" })}
              </button>
              <button
                type="button"
                className="tc-btn tc-btn-primary"
                onClick={() => void commit()}
                disabled={saving || !validation.canSave}
              >
                {saving ? t("common.saving", { defaultValue: "Saving…" }) : t("common.save", { defaultValue: "Save" })}
              </button>
            </div>
          </div>
        </Modal>
      )}
      <ConfirmDialog
        open={pendingDelete !== null}
        title={t("settings.customMetrics.deleteTitle", { defaultValue: "Delete custom metric" })}
        message={
          pendingDelete
            ? t("settings.customMetrics.deleteConfirm", {
                name: pendingDelete.name,
                defaultValue: `Delete custom metric "${pendingDelete.name}"?`,
              })
            : ""
        }
        confirmLabel={t("common.delete", { defaultValue: "Delete" })}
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
