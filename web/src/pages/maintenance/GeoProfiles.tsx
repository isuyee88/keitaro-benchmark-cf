// GeoProfiles.tsx —— Maintenance → Geo profiles（命名国家组，列表 + Create 弹层）。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DataTableColumn } from "mantine-datatable";

import Modal from "../../components/Modal";
import ConfirmDialog from "../../components/ConfirmDialog";
import TcDataTable from "../../components/TcDataTable";
import { fetchSettings, newId, saveSettings, type GeoProfile } from "../../lib/settings";
import { settingsRetryOptions } from "../../lib/settings-retry";
import { invalidateGeoProfiles } from "../../lib/geo-profiles";
import CountrySelect from "../../components/CountrySelect";
import { countryLabel, normalizeCountryValues } from "../../../../shared/countries";
import { useHelp } from "../../components/HelpPanel";

export default function GeoProfiles() {
  const help = useHelp();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["settings"], queryFn: fetchSettings, ...settingsRetryOptions });
  const items = q.data?.settings.geo_profiles.items ?? [];
  const [editing, setEditing] = useState<GeoProfile | null>(null);
  const [draft, setDraft] = useState<GeoProfile>({ id: "", name: "", countries: [] });
  const [saving, setSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<GeoProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  const persist = async (next: GeoProfile[]) => {
    setSaving(true);
    setError(null);
    try {
      await saveSettings("geo_profiles", { items: next });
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
    setError(null);
    setDraft({ id: newId("geo"), name: "", countries: [] });
    setEditing({ id: "", name: "", countries: [] });
  };
  const openEdit = (item: GeoProfile) => {
    setError(null);
    setDraft({ ...item, countries: normalizeCountryValues(item.countries) });
    setEditing(item);
  };
  const commit = () => {
    if (!draft.name.trim() || draft.countries.length === 0) return;
    const nextItem = { ...draft, name: draft.name.trim(), countries: normalizeCountryValues(draft.countries) };
    const next = items.some((i) => i.id === nextItem.id)
      ? items.map((i) => (i.id === nextItem.id ? nextItem : i))
      : [...items, nextItem];
    void persist(next);
  };
  const remove = (item: GeoProfile) => {
    setPendingDelete(item);
  };

  return (
    <section data-testid="maintenance-geo-profiles">
      <header className="mb-5 flex flex-wrap items-center gap-4">
        <h1 className="page-title !mb-0">Geo profiles</h1>
        <a
          className="tc-link inline-flex items-center gap-1"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            help.open("geo-profiles");
          }}
        >
          How to work with GEO profiles?
        </a>
      </header>

      {q.error != null && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 text-sm text-[var(--tc-neg)]">
          <span>Load failed: {(q.error as Error).message}</span>
          <button type="button" className="tc-btn" disabled={q.isFetching} onClick={() => void q.refetch()}>
            Retry
          </button>
        </div>
      )}
      {error && !editing && (
        <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}

      <button
        type="button"
        className="tc-btn tc-btn-primary disabled:opacity-50"
        disabled={q.isLoading || q.isError || saving}
        onClick={openNew}
        data-testid="geo-profile-create"
      >
        Create
      </button>

      <div className="mt-3" data-testid="geo-profiles-table">
        <TcDataTable<GeoProfile>
          rows={items}
          getKey={(item) => item.id}
          emptyText={q.isLoading ? "Loading…" : "No data"}
          resizableColumns
          storeColumnsKey="geo-profiles.columns.v1"
          columnToggleKey="geo-profiles.columns-visible.v1"
          columns={
            [
              {
                accessor: "name",
                title: "Name",
                width: 190,
                render: (item) => (
                  <button type="button" className="tc-link" onClick={() => openEdit(item)}>
                    {item.name}
                  </button>
                ),
              },
              {
                accessor: "countries",
                title: "Countries",
                render: (item) => (
                  <span className="text-[var(--tc-muted)]">
                    {normalizeCountryValues(item.countries).map(countryLabel).join(", ")}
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
            ] satisfies DataTableColumn<GeoProfile>[]
          }
        />
      </div>

      {editing && (
        <Modal title="Geo profile" width={500} onClose={() => setEditing(null)}>
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              commit();
            }}
          >
            {error && (
              <p role="alert" className="text-sm text-[var(--tc-neg)]">
                {error}
              </p>
            )}
            <label className="block text-sm">
              <span className="mb-1 block">Name</span>
              <input
                className="tc-input w-full"
                aria-label="Name"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <CountrySelect
              value={draft.countries}
              onChange={(countries) => setDraft({ ...draft, countries })}
              disabled={saving}
            />
            <div className="flex justify-end gap-2">
              <button type="button" className="tc-btn" onClick={() => setEditing(null)}>
                Cancel
              </button>
              <button
                type="submit"
                className="tc-btn tc-btn-primary"
                disabled={saving || !draft.name.trim() || draft.countries.length === 0}
              >
                {saving ? "Saving…" : "Save"}
              </button>
            </div>
          </form>
        </Modal>
      )}
      <ConfirmDialog
        open={pendingDelete !== null}
        title="Delete geo profile"
        message={pendingDelete ? `Delete geo profile "${pendingDelete.name}"?` : ""}
        confirmLabel="Delete"
        tone="danger"
        busy={saving}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          if (!pendingDelete) return;
          const target = pendingDelete;
          setPendingDelete(null);
          void persist(items.filter((i) => i.id !== target.id));
        }}
      />
    </section>
  );
}
