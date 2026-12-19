/**
 * @module web/src/pages/entity-editor/FlowRowsEditor
 * Multi-row paired rotation editor for Flow Schema targets (Landing + Offer + Weight + Position).
 */
import { Button, TextInput } from "@mantine/core";
import RelationSelect from "../../components/RelationSelect";
import { SliderNumberInput } from "../../components/ui-blocks/barrel";
import type { FlowRowEntry } from "./types";

/**
 * Props for {@link FlowRowsEditor}.
 */
export interface FlowRowsEditorProps {
  /** Current list of paired rotation rows. */
  rows: FlowRowEntry[];
  /** Callback fired when rows are added, edited, removed, or equalized. */
  onChange: (next: FlowRowEntry[]) => void;
  /** Optional Campaign ID used to scope Landing selection. */
  landingCampaignId?: string;
  /** Optional Flow state filter (e.g. `"active"`). */
  state?: string;
}

function formatWeightShare(weight: number, totalWeight: number): string {
  if (totalWeight <= 0) return "0%";
  const pct = (Math.max(0, Number(weight) || 0) / totalWeight) * 100;
  const rounded = Math.round(pct * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

function FlowRowMetricsFields({
  row,
  idx,
  onPatch,
}: {
  row: FlowRowEntry;
  idx: number;
  onPatch: (patch: Partial<FlowRowEntry>) => void;
}) {
  return (
    <div className="flex flex-wrap items-end gap-3">
      <div className="space-y-1">
        <span className="block text-xs text-[var(--tc-muted)]">Weight</span>
        <SliderNumberInput
          ariaLabel={`Row ${idx + 1} weight`}
          min={0}
          max={10000}
          step={1}
          size="sm"
          className="w-28"
          value={row.weight}
          onChange={(weight) => onPatch({ weight })}
        />
      </div>
      <div className="space-y-1">
        <span className="block text-xs text-[var(--tc-muted)]">Position</span>
        <TextInput
          aria-label={`Row ${idx + 1} position`}
          type="number"
          min={0}
          max={10000}
          className="w-24"
          value={row.position}
          onChange={(e) => onPatch({ position: Number(e.currentTarget.value) })}
        />
      </div>
    </div>
  );
}

function FlowRowItem({
  row,
  idx,
  totalWeight,
  landingCampaignId,
  state,
  onPatch,
  onRemove,
}: {
  row: FlowRowEntry;
  idx: number;
  totalWeight: number;
  landingCampaignId?: string;
  state?: string;
  onPatch: (patch: Partial<FlowRowEntry>) => void;
  onRemove: () => void;
}) {
  const shareLabel = formatWeightShare(row.weight, totalWeight);
  return (
    <div
      className="space-y-2.5 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3"
      data-testid={`flow-row-card-${idx}`}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-medium text-[var(--tc-text)]">Row #{idx + 1}</span>
          <span
            data-testid={`flow-row-share-${idx}`}
            className="rounded bg-[var(--tc-surface-alt)] px-1.5 py-0.5 font-mono text-[var(--tc-muted)]"
          >
            {shareLabel}
          </span>
        </div>
        <Button
          type="button"
          variant="subtle"
          color="red"
          size="compact-xs"
          aria-label={`Remove row ${idx + 1}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
      <div className="grid grid-cols-1 gap-2 @xl:grid-cols-2">
        <RelationSelect
          label={`Row ${idx + 1} landing`}
          entity="landings"
          value={row.landing_id}
          campaignId={landingCampaignId}
          state={state}
          emptyLabel="— (inherit flow) —"
          onChange={(landing_id) => onPatch({ landing_id })}
        />
        <RelationSelect
          label={`Row ${idx + 1} offer`}
          entity="offers"
          state={state}
          value={row.offer_id}
          emptyLabel="— (inherit flow) —"
          onChange={(offer_id) => onPatch({ offer_id })}
        />
      </div>
      <FlowRowMetricsFields row={row} idx={idx} onPatch={onPatch} />
    </div>
  );
}

/**
 * Edits paired Landing/Offer rotation rows inside a Flow Schema form.
 */
export function FlowRowsEditor({ rows, onChange, landingCampaignId, state }: FlowRowsEditorProps) {
  const patchRow = (idx: number, patch: Partial<FlowRowEntry>) =>
    onChange(rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  const totalWeight = rows.reduce((sum, r) => sum + Math.max(0, Number(r.weight) || 0), 0);

  return (
    <div className="@container space-y-2.5" data-testid="flow-rows-editor">
      {rows.map((row, idx) => (
        <FlowRowItem
          key={idx}
          row={row}
          idx={idx}
          totalWeight={totalWeight}
          landingCampaignId={landingCampaignId}
          state={state}
          onPatch={(patch) => patchRow(idx, patch)}
          onRemove={() => onChange(rows.filter((_, i) => i !== idx))}
        />
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="default"
            aria-label="Add rotation row"
            onClick={() => onChange([...rows, { landing_id: "", offer_id: "", weight: 100, position: rows.length }])}
          >
            Add row
          </Button>
          {rows.length > 1 && (
            <Button
              type="button"
              variant="default"
              aria-label="Equalize weights"
              data-testid="flow-rows-equalize"
              onClick={() => {
                const w = Math.floor(100 / rows.length);
                onChange(rows.map((r, i) => ({ ...r, weight: w, position: i })));
              }}
            >
              Equalize
            </Button>
          )}
        </div>
        {rows.length > 0 && (
          <span data-testid="flow-rows-total-weight" className="text-xs font-mono text-[var(--tc-muted)]">
            Total weight: {totalWeight}
          </span>
        )}
      </div>
      <p className="text-xs text-[var(--tc-muted)]">
        {rows.length > 0 && totalWeight === 0
          ? "All row weights are 0 — traffic will fall back to the flow's top-level offer / landing."
          : "Weight is relative (rows need not sum to 100). Share percentages update live above."}
      </p>
    </div>
  );
}
