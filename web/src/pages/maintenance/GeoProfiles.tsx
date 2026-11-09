// GeoProfiles.tsx —— Maintenance → Geo profiles（命名国家组，列表 + Create 弹层）。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import Modal from "../../components/Modal";
import { fetchSettings, newId, saveSettings, type GeoProfile } from "../../lib/settings";
import { invalidateGeoProfiles } from "../../lib/geo-profiles";

export default function GeoProfiles() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["settings"], queryFn: fetchSettings, retry: false });
  const [items, setItems] = useState<GeoProfile[]>([]);
  const [editing, setEditing] = useState<GeoProfile | null>(null);
  const [draft, setDraft] = useState<GeoProfile>({ id: "", name: "", countries: [] });
  const [countriesText, setCountriesText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // #84：查询返回载入列表用渲染期重置模式（React 官方推荐，替代 effect 内 setState）。
  // seenQData 初值 null=未捕获：从缓存已加载的页面打开时首渲染 q.data 即 truthy，
  // 差异比较须以「捕获状态」为前提（初值捕获则条件恒不成立）。
  const [seenQData, setSeenQData] = useState<GeoProfile[] | null>(null);
  if (q.data && seenQData === null) {
    setSeenQData(q.data.settings.geo_profiles.items);
    setItems(q.data.settings.geo_profiles.items);
  }

  const persist = async (next: GeoProfile[]) => {
    setSaving(true);
    setError(null);
    try {
      await saveSettings("geo_profiles", { items: next });
      setItems(next);
      await invalidateGeoProfiles(qc);
      await qc.invalidateQueries({ queryKey: ["settings"] });
      setEditing(null);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const openNew = () => {
    setDraft({ id: newId("geo"), name: "", countries: [] });
    setCountriesText("");
    setEditing({ id: "", name: "", countries: [] });
  };
  const openEdit = (item: GeoProfile) => {
    setDraft({ ...item, countries: [...item.countries] });
    setCountriesText(item.countries.join(", "));
    setEditing(item);
  };
  const commit = () => {
    const countries = countriesText
      .split(",")
      .map((c) => c.trim())
      .filter(Boolean);
    if (!draft.name.trim() || countries.length === 0) return;
    const nextItem = { ...draft, countries };
    const next = items.some((i) => i.id === nextItem.id)
      ? items.map((i) => (i.id === nextItem.id ? nextItem : i))
      : [...items, nextItem];
    void persist(next);
  };
  const remove = (item: GeoProfile) => {
    if (!window.confirm(`Delete geo profile "${item.name}"?`)) return;
    void persist(items.filter((i) => i.id !== item.id));
  };

  return (
    <section data-testid="maintenance-geo-profiles">
      <header className="mb-5 flex items-center gap-4">
        <h1 className="page-title mb-0">Geo profiles</h1>
        <a className="tc-link inline-flex items-center gap-1" href="#" onClick={(e) => e.preventDefault()}>
          How to work with GEO profiles?
        </a>
      </header>

      {q.error && (
        <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
          Load failed: {(q.error as Error).message}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}

      <button type="button" className="tc-btn tc-btn-primary" onClick={openNew} data-testid="geo-profile-create">
        Create
      </button>

      <div className="mt-3 border-y border-[var(--tc-border)]">
        <table className="tc-table" data-testid="geo-profiles-table">
          <thead>
            <tr>
              <th className="w-[190px]">Name</th>
              <th>Countries</th>
              <th className="w-[60px]" aria-label="actions" />
            </tr>
          </thead>
          <tbody>
            {q.isLoading && (
              <tr>
                <td colSpan={3}>Loading…</td>
              </tr>
            )}
            {items.map((item) => (
              <tr key={item.id}>
                <td>
                  <button type="button" className="tc-link" onClick={() => openEdit(item)}>
                    {item.name}
                  </button>
                </td>
                <td className="whitespace-normal py-2 text-[var(--tc-muted)]">{item.countries.join(", ")}</td>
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
          </tbody>
        </table>
      </div>

      {editing && (
        <Modal title="Geo profile" width={500} onClose={() => setEditing(null)}>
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
              <span className="mb-1 block">Countries</span>
              <textarea
                className="min-h-[120px] w-full rounded-md border border-[var(--tc-border)] p-3 text-sm"
                aria-label="Countries"
                placeholder="United States, Canada"
                value={countriesText}
                onChange={(e) => setCountriesText(e.target.value)}
              />
              <span className="mt-1 block text-xs text-[var(--tc-text-muted)]">Comma-separated country names.</span>
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className="tc-btn" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="tc-btn tc-btn-primary"
                disabled={saving || !draft.name.trim() || !countriesText.trim()}
                onClick={commit}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </section>
  );
}
