/**
 * @module web/src/pages/maintenance/GeoProfiles
 * Maintenance page for managing named Geo profile country groups.
 */
// GeoProfiles.tsx —— Maintenance → Geo profiles（命名国家组，列表 + Create 弹层）。
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { DataTableColumn } from "mantine-datatable";
import { useTranslation } from "react-i18next";
import { Button, TextInput, UnstyledButton } from "@mantine/core";

import Modal from "../../components/Modal";
import ConfirmDialog from "../../components/ConfirmDialog";
import TcDataTable from "../../components/TcDataTable";
import { fetchSettings, newId, saveSettings, type GeoProfile } from "../../lib/settings";
import { settingsRetryOptions } from "../../lib/settings-retry";
import { invalidateGeoProfiles } from "../../lib/geo-profiles";
import CountrySelect from "../../components/CountrySelect";
import { countryLabel, normalizeCountryValues } from "../../../../shared/countries";
import { useHelp } from "../../components/HelpPanel";

/** Maintenance page for creating, editing, and deleting named Geo profiles. */
export default function GeoProfiles() {
  const { t } = useTranslation();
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
        <h1 className="page-title !mb-0">{t("maintenance.geoProfiles.title", { defaultValue: "Geo profiles" })}</h1>
        <UnstyledButton
          type="button"
          className="tc-link inline-flex items-center gap-1"
          onClick={() => help.open("geo-profiles")}
        >
          {t("maintenance.geoProfiles.help", { defaultValue: "How to work with GEO profiles?" })}
        </UnstyledButton>
      </header>

      {q.error != null && (
        <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 text-sm text-[var(--tc-neg)]">
          <span>
            {t("maintenance.geoProfiles.loadFailed", {
              message: (q.error as Error).message,
              defaultValue: `Load failed: ${(q.error as Error).message}`,
            })}
          </span>
          <Button type="button" variant="default" disabled={q.isFetching} onClick={() => void q.refetch()}>
            {t("common.retry", { defaultValue: "Retry" })}
          </Button>
        </div>
      )}
      {error && !editing && (
        <p role="alert" className="mb-3 text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}

      <Button
        type="button"
        disabled={q.isLoading || q.isError || saving}
        onClick={openNew}
        data-testid="geo-profile-create"
      >
        {t("common.create", { defaultValue: "Create" })}
      </Button>

      <div className="mt-3" data-testid="geo-profiles-table">
        <TcDataTable<GeoProfile>
          rows={items}
          getKey={(item) => item.id}
          emptyText={
            q.isLoading
              ? t("common.loading", { defaultValue: "Loading…" })
              : t("common.noData", { defaultValue: "No data" })
          }
          resizableColumns
          storeColumnsKey="geo-profiles.columns.v1"
          columnToggleKey="geo-profiles.columns-visible.v1"
          columns={
            [
              {
                accessor: "name",
                title: t("maintenance.geoProfiles.colName", { defaultValue: "Name" }),
                width: 190,
                render: (item) => (
                  <UnstyledButton type="button" className="tc-link" onClick={() => openEdit(item)}>
                    {item.name}
                  </UnstyledButton>
                ),
              },
              {
                accessor: "countries",
                title: t("maintenance.geoProfiles.colCountries", { defaultValue: "Countries" }),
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
                  <UnstyledButton
                    type="button"
                    className="tc-link"
                    onClick={() => remove(item)}
                    aria-label={t("maintenance.geoProfiles.deleteAria", {
                      name: item.name,
                      defaultValue: `Delete ${item.name}`,
                    })}
                  >
                    {t("common.delete", { defaultValue: "Delete" })}
                  </UnstyledButton>
                ),
              },
            ] satisfies DataTableColumn<GeoProfile>[]
          }
        />
      </div>

      {editing && (
        <Modal
          title={t("maintenance.geoProfiles.editTitle", { defaultValue: "Geo profile" })}
          width={500}
          closeDisabled={saving}
          onClose={() => setEditing(null)}
          footer={
            <div className="flex justify-end gap-2">
              <Button type="button" variant="default" disabled={saving} onClick={() => setEditing(null)}>
                {t("common.cancel", { defaultValue: "Cancel" })}
              </Button>
              <Button
                type="submit"
                form="geo-profile-form"
                disabled={saving || !draft.name.trim() || draft.countries.length === 0}
              >
                {saving ? t("common.saving", { defaultValue: "Saving…" }) : t("common.save", { defaultValue: "Save" })}
              </Button>
            </div>
          }
        >
          <form
            id="geo-profile-form"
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
            <TextInput
              label={t("maintenance.geoProfiles.name", { defaultValue: "Name" })}
              aria-label={t("maintenance.geoProfiles.name", { defaultValue: "Name" })}
              size="xs"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.currentTarget.value })}
            />
            <CountrySelect
              value={draft.countries}
              onChange={(countries) => setDraft({ ...draft, countries })}
              disabled={saving}
            />
          </form>
        </Modal>
      )}
      <ConfirmDialog
        open={pendingDelete !== null}
        title={t("maintenance.geoProfiles.deleteTitle", { defaultValue: "Delete geo profile" })}
        message={
          pendingDelete
            ? t("maintenance.geoProfiles.deleteConfirm", {
                name: pendingDelete.name,
                defaultValue: `Delete geo profile "${pendingDelete.name}"?`,
              })
            : ""
        }
        confirmLabel={t("common.delete", { defaultValue: "Delete" })}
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
