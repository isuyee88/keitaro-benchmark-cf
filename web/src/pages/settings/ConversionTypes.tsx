// ConversionTypes.tsx —— Settings → Conversion types（列表 + Add new 弹层，CRUD 即时保存）。
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { NativeSelect } from "@mantine/core";
import type { DataTableColumn } from "mantine-datatable";

import Modal from "../../components/Modal";
import ConfirmDialog from "../../components/ConfirmDialog";
import TcDataTable from "../../components/TcDataTable";
import { newId, type ConversionType } from "../../lib/settings";
import { validateConversionTypeDraft } from "../../lib/conversion-type-form";
import { SettingsShell } from "./SettingsShell";
import { offerCapacityEffect } from "../../../../shared/conversion-capacity";

const EMPTY: ConversionType = {
  id: "",
  name: "",
  values: [],
  includeInConversions: true,
  includeInRevenue: true,
  sendPostback: false,
  nextStatuses: [],
  offerCapacity: "ignore",
  trackingSnippet: "",
};

export default function ConversionTypes({
  initial,
  persist,
  saving,
  error,
}: {
  initial: ConversionType[];
  persist: (items: ConversionType[]) => Promise<boolean> | void;
  saving: boolean;
  error?: string | null;
}) {
  const { t } = useTranslation();
  const [items, setItems] = useState(initial);
  const [editing, setEditing] = useState<ConversionType | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ConversionType | null>(null);
  const [draft, setDraft] = useState<ConversionType>(EMPTY);
  const [valuesText, setValuesText] = useState("");
  const [touched, setTouched] = useState({ name: false, values: false });

  // #84：props 变化重置列表用渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setItems(initial);
  }

  const openNew = () => {
    setDraft({ ...EMPTY, id: newId("type") });
    setValuesText("");
    setTouched({ name: false, values: false });
    setEditing({ ...EMPTY });
  };
  const openEdit = (item: ConversionType) => {
    setDraft({
      ...item,
      values: [...item.values],
      nextStatuses: [...item.nextStatuses],
      offerCapacity: offerCapacityEffect(item.id, [item]),
    });
    setValuesText(item.values.join(", "));
    setTouched({ name: false, values: false });
    setEditing(item);
  };
  // #1547：字段校验与 Save 禁用同源；边界输入给明确提示，不再静默 return。
  const validation = validateConversionTypeDraft({
    name: draft.name,
    valuesText,
    trackingSnippet: draft.trackingSnippet ?? "",
  });
  const showNameError = (touched.name || touched.values) && validation.nameError;
  const showValuesError = touched.values && validation.valuesError;
  const commit = async () => {
    if (!validation.canSave) return;
    const nextItem = { ...draft, name: draft.name.trim(), values: validation.values };
    const next = items.some((i) => i.id === nextItem.id)
      ? items.map((i) => (i.id === nextItem.id ? nextItem : i))
      : [...items, nextItem];
    const ok = await persist(next);
    if (ok !== false) {
      setItems(next);
      setEditing(null);
    }
  };
  const remove = (item: ConversionType) => {
    setPendingDelete(item);
  };

  const nextNames = (item: ConversionType) =>
    item.nextStatuses.map((id) => items.find((other) => other.id === id)?.name || id).join(", ");

  return (
    <SettingsShell
      title={t("settings.conversionTypes.title")}
      help={t("settings.conversionTypes.help")}
      helpTopic="conversion-types"
      error={error}
      wide
    >
      <button type="button" className="tc-btn tc-btn-primary" onClick={openNew} data-testid="conversion-type-add">
        {t("settings.conversionTypes.addNew")}
      </button>

      <div className="mt-3" data-testid="conversion-types-table">
        <TcDataTable<ConversionType>
          rows={items}
          getKey={(item) => item.id}
          emptyText={t("settings.conversionTypes.noData")}
          resizableColumns
          storeColumnsKey="conversion-types.columns.v1"
          columnToggleKey="conversion-types.columns-visible.v1"
          columns={
            [
              {
                accessor: "name",
                title: t("settings.conversionTypes.colName"),
                width: 150,
                render: (item) => (
                  <button type="button" className="tc-link" onClick={() => openEdit(item)}>
                    {item.name}
                  </button>
                ),
              },
              {
                accessor: "values",
                title: t("settings.conversionTypes.colValues"),
                render: (item) => (
                  <span className="flex flex-wrap gap-1">
                    {item.values.map((v) => (
                      <span
                        key={v}
                        className="rounded bg-[var(--tc-active)] px-2 py-0.5 text-xs text-[var(--tc-muted)]"
                      >
                        {v}
                      </span>
                    ))}
                  </span>
                ),
              },
              {
                accessor: "includeInConversions",
                title: t("settings.conversionTypes.colInConversions"),
                width: 150,
                render: (item) => (item.includeInConversions ? "✓" : "—"),
              },
              {
                accessor: "includeInRevenue",
                title: t("settings.conversionTypes.colInRevenue"),
                width: 140,
                render: (item) => (item.includeInRevenue ? "✓" : "—"),
              },
              {
                accessor: "sendPostback",
                title: t("settings.conversionTypes.colSendPostback"),
                width: 170,
                render: (item) =>
                  item.sendPostback ? t("settings.conversionTypes.send") : t("settings.conversionTypes.doNotSend"),
              },
              {
                accessor: "nextStatuses",
                title: t("settings.conversionTypes.colNextStatuses"),
                width: 140,
                sortable: false,
                // #480：Next statuses 列——可查看已配置的有向后继流转。
                render: (item) => (
                  <span className="text-[var(--tc-muted)]">{item.nextStatuses.length > 0 ? nextNames(item) : "—"}</span>
                ),
              },
              {
                accessor: "offerCapacity",
                title: t("settings.conversionTypes.colOfferCapacity"),
                render: (item) => offerCapacityEffect(item.id, [item]),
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
                    aria-label={`${t("settings.conversionTypes.delete")} ${item.name}`}
                  >
                    {t("settings.conversionTypes.delete")}
                  </button>
                ),
              },
            ] satisfies DataTableColumn<ConversionType>[]
          }
        />
      </div>

      {editing && (
        <Modal title={t("settings.conversionTypes.dialogTitle")} width={500} onClose={() => setEditing(null)}>
          <div className="space-y-4">
            <label className="block text-sm">
              <span className="mb-1 block">{t("settings.conversionTypes.fieldName")}</span>
              <input
                className="tc-input w-full"
                aria-label={t("settings.conversionTypes.fieldName")}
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
                  data-testid="conversion-type-name-error"
                  className="mt-1 block text-xs text-[var(--tc-neg)]"
                >
                  {showNameError}
                </span>
              )}
            </label>
            <label className="block text-sm">
              <span className="mb-1 block">{t("settings.conversionTypes.fieldValues")}</span>
              <input
                className="tc-input w-full"
                aria-label={t("settings.conversionTypes.fieldValues")}
                aria-invalid={Boolean(showValuesError)}
                placeholder="sale, approved, done"
                value={valuesText}
                onChange={(e) => {
                  setTouched((t) => ({ ...t, values: true }));
                  setValuesText(e.target.value);
                }}
              />
              {showValuesError ? (
                <span
                  role="alert"
                  data-testid="conversion-type-values-error"
                  className="mt-1 block text-xs text-[var(--tc-neg)]"
                >
                  {showValuesError}
                </span>
              ) : (
                <span className="mt-1 block text-xs text-[var(--tc-text-muted)]">
                  {t("settings.conversionTypes.fieldValuesHint")}
                </span>
              )}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.includeInConversions}
                onChange={(e) => setDraft({ ...draft, includeInConversions: e.target.checked })}
              />
              {t("settings.conversionTypes.fieldInConversions")}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.includeInRevenue}
                onChange={(e) => setDraft({ ...draft, includeInRevenue: e.target.checked })}
              />
              {t("settings.conversionTypes.fieldInRevenue")}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.sendPostback}
                onChange={(e) => setDraft({ ...draft, sendPostback: e.target.checked })}
              />
              {t("settings.conversionTypes.fieldSendPostback")}
            </label>
            {/* #296：Tracking 代码片段（Postback URL / Pixel / JS Script）。纯配置持久化，
                供运营在转化类型编辑器里复制/粘贴，运行时未消费（见 src/lib/settings.ts 注释）。 */}
            <label className="block text-sm">
              <span className="mb-1 block">{t("settings.conversionTypes.fieldTrackingSnippet")}</span>
              <textarea
                className="tc-input w-full font-mono"
                aria-label={t("settings.conversionTypes.fieldTrackingSnippet")}
                aria-invalid={Boolean(validation.snippetError)}
                rows={6}
                placeholder="https://{domain}/api/postback?..."
                value={draft.trackingSnippet ?? ""}
                onChange={(e) => setDraft({ ...draft, trackingSnippet: e.target.value })}
              />
              <span className="mt-1 block text-xs text-[var(--tc-text-muted)]">
                {t("settings.conversionTypes.fieldTrackingSnippetHint")}
              </span>
              {validation.snippetError && (
                <span
                  role="alert"
                  data-testid="conversion-type-snippet-error"
                  className="mt-1 block text-xs text-[var(--tc-neg)]"
                >
                  {validation.snippetError}
                </span>
              )}
            </label>
            <label className="block text-sm">
              <span className="mb-1 block">{t("settings.conversionTypes.fieldOfferCapacity")}</span>
              <NativeSelect
                w="100%"
                aria-label={t("settings.conversionTypes.fieldOfferCapacity")}
                value={draft.offerCapacity ?? "ignore"}
                onChange={(event) =>
                  setDraft({ ...draft, offerCapacity: event.currentTarget.value as ConversionType["offerCapacity"] })
                }
                data={[
                  { value: "increase", label: t("settings.conversionTypes.capacityIncrease") },
                  { value: "decrease", label: t("settings.conversionTypes.capacityDecrease") },
                  { value: "ignore", label: t("settings.conversionTypes.capacityIgnore") },
                ]}
              />
            </label>
            {/* #49/#480 Next statuses：有向合法流转（复选组，选项 = 其他类型，自身被排除防自环）。 */}
            <fieldset className="space-y-2">
              <legend className="block text-sm">{t("settings.conversionTypes.fieldNextStatuses")}</legend>
              {items
                .filter((i) => i.id !== draft.id)
                .map((i) => (
                  <label key={i.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      data-testid={`next-status-${i.id}`}
                      checked={draft.nextStatuses.includes(i.id)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          nextStatuses: e.target.checked
                            ? [...draft.nextStatuses, i.id]
                            : draft.nextStatuses.filter((s) => s !== i.id),
                        })
                      }
                    />
                    {i.name || i.id}
                  </label>
                ))}
              {items.filter((i) => i.id !== draft.id).length === 0 && (
                <span className="block text-xs text-[var(--tc-text-muted)]">
                  {t("settings.conversionTypes.noOtherTypes")}
                </span>
              )}
            </fieldset>
            <p className="text-xs text-[var(--tc-text-muted)]">{t("settings.conversionTypes.semanticsNote")}</p>
            {error && (
              <p
                role="alert"
                data-testid="conversion-type-save-error"
                className="rounded border border-[var(--tc-danger-border)] bg-[var(--tc-danger-bg)] p-2 text-sm text-[var(--tc-neg)]"
              >
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className="tc-btn" onClick={() => setEditing(null)}>
                {t("settings.conversionTypes.cancel")}
              </button>
              <button
                type="button"
                className="tc-btn tc-btn-primary"
                onClick={() => void commit()}
                disabled={saving || !validation.canSave}
              >
                {saving ? t("settings.conversionTypes.saving") : t("settings.conversionTypes.save")}
              </button>
            </div>
          </div>
        </Modal>
      )}
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete conversion type"
        message={pendingDelete ? t("settings.conversionTypes.confirmDelete", { name: pendingDelete.name }) : ""}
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
