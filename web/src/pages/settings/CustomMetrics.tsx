// CustomMetrics.tsx —— Settings → Custom metrics（列表 + Add new 弹层，CRUD 即时保存）。
import { useEffect, useState } from "react";

import Modal from "../../components/Modal";
import { newId, type CustomMetric } from "../../lib/settings";
import { SettingsShell } from "./SettingsShell";

const EMPTY: CustomMetric = { id: "", name: "", formula: "", format: "number", decimals: 2 };

export default function CustomMetrics({
  initial,
  persist,
  saving,
  error,
}: {
  initial: CustomMetric[];
  persist: (items: CustomMetric[]) => void;
  saving: boolean;
  error?: string | null;
}) {
  const [items, setItems] = useState(initial);
  const [editing, setEditing] = useState<CustomMetric | null>(null);
  const [draft, setDraft] = useState<CustomMetric>(EMPTY);

  useEffect(() => setItems(initial), [initial]);

  const openNew = () => {
    setDraft({ ...EMPTY, id: newId("metric") });
    setEditing({ ...EMPTY });
  };
  const openEdit = (item: CustomMetric) => {
    setDraft({ ...item });
    setEditing(item);
  };
  const commit = () => {
    if (!draft.name.trim() || !draft.formula.trim()) return;
    const next = items.some((i) => i.id === draft.id)
      ? items.map((i) => (i.id === draft.id ? draft : i))
      : [...items, draft];
    setItems(next);
    persist(next);
    setEditing(null);
  };
  const remove = (item: CustomMetric) => {
    if (!window.confirm(`Delete custom metric "${item.name}"?`)) return;
    const next = items.filter((i) => i.id !== item.id);
    setItems(next);
    persist(next);
  };

  return (
    <SettingsShell title="Custom metrics" help="How to work with custom metrics?" error={error} wide>
      <button type="button" className="tc-btn tc-btn-primary" onClick={openNew} data-testid="custom-metric-add">
        Add new
      </button>

      <div className="mt-3 border-y border-[#E0E0E0]">
        <table className="tc-table" data-testid="custom-metrics-table">
          <thead>
            <tr>
              <th className="w-[80px]">ID</th>
              <th>Name</th>
              <th>Formula</th>
              <th className="w-[120px]">Format</th>
              <th className="w-[100px]">Decimals</th>
              <th className="w-[60px]" aria-label="actions" />
            </tr>
          </thead>
          <tbody>
            {items.length === 0 && (
              <tr>
                <td colSpan={6} className="text-center text-[#9E9E9E]">
                  No data
                </td>
              </tr>
            )}
            {items.map((item) => (
              <tr key={item.id}>
                <td>{item.id}</td>
                <td>
                  <button type="button" className="tc-link" onClick={() => openEdit(item)}>
                    {item.name}
                  </button>
                </td>
                <td>{item.formula}</td>
                <td>{item.format}</td>
                <td>{item.decimals}</td>
                <td>
                  <button type="button" className="tc-link" onClick={() => remove(item)} aria-label={`删除 ${item.name}`}>
                    Delete
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <Modal title="Custom metric" width={500} onClose={() => setEditing(null)}>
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
              <span className="mb-1 block">Formula</span>
              <input
                className="tc-input w-full"
                aria-label="Formula"
                placeholder="revenue / clicks"
                value={draft.formula}
                onChange={(e) => setDraft({ ...draft, formula: e.target.value })}
              />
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
                  value={draft.decimals}
                  onChange={(e) => setDraft({ ...draft, decimals: Number(e.target.value) })}
                />
              </label>
            </div>
            <p className="text-xs text-[#9E9E9E]">
              Stored as report metadata. Formula evaluation is not wired into the report engine yet (F7).
            </p>
            <div className="flex justify-end gap-2">
              <button type="button" className="tc-btn" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="tc-btn tc-btn-primary"
                onClick={commit}
                disabled={saving || !draft.name.trim() || !draft.formula.trim()}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </SettingsShell>
  );
}
