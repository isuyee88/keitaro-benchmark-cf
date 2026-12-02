// ConversionTypes.tsx —— Settings → Conversion types（列表 + Add new 弹层，CRUD 即时保存）。
import { useState } from "react";

import Modal from "../../components/Modal";
import ConfirmDialog from "../../components/ConfirmDialog";
import { newId, type ConversionType } from "../../lib/settings";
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
  persist: (items: ConversionType[]) => void;
  saving: boolean;
  error?: string | null;
}) {
  const [items, setItems] = useState(initial);
  const [editing, setEditing] = useState<ConversionType | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ConversionType | null>(null);
  const [draft, setDraft] = useState<ConversionType>(EMPTY);
  const [valuesText, setValuesText] = useState("");

  // #84：props 变化重置列表用渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  const [prevInitial, setPrevInitial] = useState(initial);
  if (prevInitial !== initial) {
    setPrevInitial(initial);
    setItems(initial);
  }

  const openNew = () => {
    setDraft({ ...EMPTY, id: newId("type") });
    setValuesText("");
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
    setEditing(item);
  };
  const commit = () => {
    const values = valuesText
      .split(",")
      .map((v) => v.trim())
      .filter(Boolean);
    if (!draft.name.trim() || values.length === 0) return;
    const nextItem = { ...draft, values };
    const next = items.some((i) => i.id === nextItem.id)
      ? items.map((i) => (i.id === nextItem.id ? nextItem : i))
      : [...items, nextItem];
    setItems(next);
    persist(next);
    setEditing(null);
  };
  const remove = (item: ConversionType) => {
    setPendingDelete(item);
  };

  return (
    <SettingsShell
      title="Conversion types"
      help="How to work with conversion types?"
      helpTopic="conversion-types"
      error={error}
      wide
    >
      <button type="button" className="tc-btn tc-btn-primary" onClick={openNew} data-testid="conversion-type-add">
        Add new
      </button>

      <div className="mt-3 overflow-x-auto border-y border-[var(--tc-border)]">
        <table className="tc-table" data-testid="conversion-types-table">
          <thead>
            <tr>
              <th className="w-[150px]">Name</th>
              <th>Parameter values</th>
              <th className="w-[150px]">Include in conversions</th>
              <th className="w-[140px]">Include in revenue</th>
              <th className="w-[170px]">Send postback to traffic source</th>
              <th>Offer capacity</th>
              <th className="w-[60px]" aria-label="actions" />
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>
                  <button type="button" className="tc-link" onClick={() => openEdit(item)}>
                    {item.name}
                  </button>
                </td>
                <td>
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
                </td>
                <td>{item.includeInConversions ? "✓" : "—"}</td>
                <td>{item.includeInRevenue ? "✓" : "—"}</td>
                <td>{item.sendPostback ? "Send" : "Do not send"}</td>
                <td>{offerCapacityEffect(item.id, [item])}</td>
                <td>
                  <button
                    type="button"
                    className="tc-link"
                    onClick={() => remove(item)}
                    aria-label={`删除 ${item.name}`}
                  >
                    Delete
                  </button>
                </td>
              </tr>
            ))}
            {items.length === 0 && (
              <tr>
                <td colSpan={7} className="text-center text-[var(--tc-text-muted)]">
                  No data
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {editing && (
        <Modal title="Conversion type" width={500} onClose={() => setEditing(null)}>
          <div className="space-y-4">
            <label className="block text-sm">
              <span className="mb-1 block">Name</span>
              <input
                className="tc-input w-full"
                aria-label="Name"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label className="block text-sm">
              <span className="mb-1 block">Parameter values</span>
              <input
                className="tc-input w-full"
                aria-label="Parameter values"
                placeholder="sale, approved, done"
                value={valuesText}
                onChange={(e) => setValuesText(e.target.value)}
              />
              <span className="mt-1 block text-xs text-[var(--tc-text-muted)]">
                Comma-separated; used by postback status matching.
              </span>
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.includeInConversions}
                onChange={(e) => setDraft({ ...draft, includeInConversions: e.target.checked })}
              />
              Include in conversions
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.includeInRevenue}
                onChange={(e) => setDraft({ ...draft, includeInRevenue: e.target.checked })}
              />
              Include in revenue
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={draft.sendPostback}
                onChange={(e) => setDraft({ ...draft, sendPostback: e.target.checked })}
              />
              Send postback to traffic source
            </label>
            {/* #296：Tracking 代码片段（Postback URL / Pixel / JS Script）。纯配置持久化，
                供运营在转化类型编辑器里复制/粘贴，运行时未消费（见 src/lib/settings.ts 注释）。 */}
            <label className="block text-sm">
              <span className="mb-1 block">Tracking code snippet</span>
              <textarea
                className="tc-input w-full font-mono"
                aria-label="Tracking code snippet"
                rows={6}
                placeholder="https://{domain}/api/postback?..."
                value={draft.trackingSnippet ?? ""}
                onChange={(e) => setDraft({ ...draft, trackingSnippet: e.target.value })}
              />
              <span className="mt-1 block text-xs text-[var(--tc-text-muted)]">
                Postback URL / pixel / JS script. Stored per conversion type; paste here and save.
              </span>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block">Offer capacity</span>
              <select
                className="tc-input w-full"
                aria-label="Offer capacity"
                value={draft.offerCapacity ?? "ignore"}
                onChange={(event) =>
                  setDraft({ ...draft, offerCapacity: event.target.value as ConversionType["offerCapacity"] })
                }
              >
                <option value="increase">Increase used capacity</option>
                <option value="decrease">Release used capacity</option>
                <option value="ignore">No change</option>
              </select>
            </label>
            {/* #49 Next statuses：有向合法流转（复选组，选项 = 其他类型，自身被排除防自环）。 */}
            <fieldset className="space-y-2">
              <legend className="block text-sm">Next statuses</legend>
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
                <span className="block text-xs text-[var(--tc-text-muted)]">No other conversion types yet.</span>
              )}
            </fieldset>
            <p className="text-xs text-[var(--tc-text-muted)]">
              Parameter values determine the conversion type. Include options control report totals. Send postback
              controls new callbacks to the traffic source, together with its status scope. Campaign callbacks and
              already queued requests are unaffected. Disabled by default.
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" className="tc-btn" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="tc-btn tc-btn-primary"
                onClick={commit}
                disabled={saving || !draft.name.trim() || valuesText.trim() === ""}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </Modal>
      )}
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete conversion type"
        message={pendingDelete ? `Delete conversion type "${pendingDelete.name}"?` : ""}
        confirmLabel="Delete"
        tone="danger"
        busy={saving}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (!pendingDelete) return;
          const next = items.filter((i) => i.id !== pendingDelete.id);
          setItems(next);
          persist(next);
          setPendingDelete(null);
        }}
      />
    </SettingsShell>
  );
}
