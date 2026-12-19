/**
 * @module web/src/components/FavoritesBatchPicker
 * Popover-based favorites batch picker for quickly attaching starred Landings/Offers
 * or applying saved Flow Filter presets (#1685).
 */
import { useContext, useState } from "react";
import { Button, Checkbox, Popover, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { DialogDepth, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";
import {
  addEntityFavorites,
  getEntityFavorites,
  getFilterFavorites,
  removeFilterFavorite,
  saveFilterFavorite,
  toggleEntityFavorite,
  type FavoriteEntityItem,
  type FavoriteEntityKind,
  type FavoriteFilterPreset,
} from "../lib/entity-favorites";

function EntityFavoritesDropdownBody({
  favorites,
  selected,
  canStarCurrent,
  maxRemaining,
  onToggleSelect,
  onRemoveFavorite,
  onStarCurrent,
  onCancel,
  onAttach,
}: {
  favorites: FavoriteEntityItem[];
  selected: string[];
  canStarCurrent: boolean;
  maxRemaining: number;
  onToggleSelect: (id: string) => void;
  onRemoveFavorite: (item: FavoriteEntityItem) => void;
  onStarCurrent: () => void;
  onCancel: () => void;
  onAttach: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-[var(--tc-text)]">
          {t("favorites.pickHeading", "Quick batch attach")}
        </span>
        <Button type="button" variant="subtle" size="compact-xs" disabled={!canStarCurrent} onClick={onStarCurrent}>
          {t("favorites.starCurrent", "+ Star current")}
        </Button>
      </div>
      {favorites.length === 0 ? (
        <p className="text-xs text-[var(--tc-muted)]">
          {t("favorites.emptyHint", "No starred items yet. Select targets below and click '+ Star current'.")}
        </p>
      ) : (
        <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
          {favorites.map((item) => (
            <div key={item.id} className="flex items-center justify-between gap-2 text-xs">
              <Checkbox
                size="xs"
                label={item.label}
                checked={selected.includes(item.id)}
                onChange={() => onToggleSelect(item.id)}
              />
              <Button type="button" variant="subtle" size="compact-xs" onClick={() => onRemoveFavorite(item)}>
                ×
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center justify-end gap-2 border-t border-[var(--tc-border)] pt-2">
        <Button type="button" size="compact-xs" variant="default" onClick={onCancel}>
          {t("common.cancel", "Cancel")}
        </Button>
        <Button
          type="button"
          size="compact-xs"
          disabled={selected.length === 0 || maxRemaining <= 0}
          onClick={onAttach}
        >
          {t("favorites.attachSelected", "Attach ({{count}})", { count: selected.length })}
        </Button>
      </div>
    </>
  );
}

export function EntityFavoritesBatchPicker({
  kind,
  existingTargets,
  maxRemaining,
  onBatchAttach,
}: {
  kind: FavoriteEntityKind;
  existingTargets: string[];
  maxRemaining: number;
  onBatchAttach: (ids: string[]) => void;
}) {
  const { t } = useTranslation();
  const depth = useContext(DialogDepth);
  const [open, setOpen] = useState(false);
  const [favorites, setFavorites] = useState<FavoriteEntityItem[]>(() => getEntityFavorites(kind));
  const [selected, setSelected] = useState<string[]>([]);
  useEscapeLayer(() => setOpen(false), open);

  const toggleSelect = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const saveCurrentToFavorites = () => {
    const valid = existingTargets.map((id) => id.trim()).filter(Boolean);
    if (!valid.length) return;
    setFavorites(
      addEntityFavorites(
        kind,
        valid.map((id) => ({ id, label: "#" + id })),
      ),
    );
  };

  const attachSelected = () => {
    const toAttach = selected.filter(Boolean).slice(0, Math.max(0, maxRemaining));
    if (toAttach.length) onBatchAttach(toAttach);
    setSelected([]);
    setOpen(false);
  };

  return (
    <Popover opened={open} onChange={setOpen} position="bottom-start" withArrow shadow="md" zIndex={popupZIndex(depth)}>
      <Popover.Target>
        <Button
          type="button"
          variant="subtle"
          size="xs"
          data-testid={"favorites-batch-picker-" + kind}
          onClick={() => {
            setFavorites(getEntityFavorites(kind));
            setOpen((v) => !v);
          }}
        >
          ★ {t("favorites.batchAttach", "Favorites ({{count}})", { count: favorites.length })}
        </Button>
      </Popover.Target>
      <Popover.Dropdown className="w-72 space-y-2 p-3">
        <EntityFavoritesDropdownBody
          favorites={favorites}
          selected={selected}
          canStarCurrent={existingTargets.some((x) => Boolean(x.trim()))}
          maxRemaining={maxRemaining}
          onToggleSelect={toggleSelect}
          onRemoveFavorite={(item) => setFavorites(toggleEntityFavorite(kind, item))}
          onStarCurrent={saveCurrentToFavorites}
          onCancel={() => setOpen(false)}
          onAttach={attachSelected}
        />
      </Popover.Dropdown>
    </Popover>
  );
}

function FilterFavoritesDropdownBody({
  name,
  currentJson,
  presets,
  onNameChange,
  onSave,
  onApply,
  onRemove,
}: {
  name: string;
  currentJson: string;
  presets: FavoriteFilterPreset[];
  onNameChange: (next: string) => void;
  onSave: () => void;
  onApply: (json: string) => void;
  onRemove: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      <div className="flex items-center gap-1.5">
        <TextInput
          size="xs"
          className="flex-1"
          placeholder={t("favorites.presetNamePlaceholder", "Save current filters as…")}
          value={name}
          onChange={(e) => onNameChange(e.currentTarget.value)}
        />
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={!name.trim() || !currentJson.trim()}
          onClick={onSave}
        >
          {t("common.save", "Save")}
        </Button>
      </div>
      {presets.length === 0 ? (
        <p className="text-xs text-[var(--tc-muted)]">
          {t("favorites.noFilterPresets", "No saved filter favorites yet.")}
        </p>
      ) : (
        <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
          {presets.map((preset) => (
            <div key={preset.id} className="flex items-center justify-between gap-2 text-xs">
              <Button
                type="button"
                variant="subtle"
                size="compact-xs"
                className="min-w-0 flex-1 justify-start truncate"
                onClick={() => onApply(preset.json)}
              >
                {preset.name}
              </Button>
              <Button type="button" variant="subtle" size="compact-xs" onClick={() => onRemove(preset.id)}>
                ×
              </Button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function FilterFavoritesPicker({
  currentJson,
  onApplyPreset,
}: {
  currentJson: string;
  onApplyPreset: (json: string) => void;
}) {
  const { t } = useTranslation();
  const depth = useContext(DialogDepth);
  const [open, setOpen] = useState(false);
  const [presets, setPresets] = useState<FavoriteFilterPreset[]>(() => getFilterFavorites());
  const [name, setName] = useState("");
  useEscapeLayer(() => setOpen(false), open);

  const handleSave = () => {
    if (!name.trim() || !currentJson.trim()) return;
    setPresets(saveFilterFavorite(name, currentJson));
    setName("");
  };

  return (
    <Popover opened={open} onChange={setOpen} position="bottom-start" withArrow shadow="md" zIndex={popupZIndex(depth)}>
      <Popover.Target>
        <Button
          type="button"
          variant="subtle"
          size="xs"
          data-testid="favorites-filter-presets-btn"
          onClick={() => {
            setPresets(getFilterFavorites());
            setOpen((v) => !v);
          }}
        >
          ★ {t("favorites.filterPresets", "Filter favorites ({{count}})", { count: presets.length })}
        </Button>
      </Popover.Target>
      <Popover.Dropdown className="w-80 space-y-2 p-3">
        <FilterFavoritesDropdownBody
          name={name}
          currentJson={currentJson}
          presets={presets}
          onNameChange={setName}
          onSave={handleSave}
          onApply={(json) => {
            onApplyPreset(json);
            setOpen(false);
          }}
          onRemove={(id) => setPresets(removeFilterFavorite(id))}
        />
      </Popover.Dropdown>
    </Popover>
  );
}
