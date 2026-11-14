import type { FlowPoolEntry } from "../lib/flow-pools";
import RelationSelect from "./RelationSelect";

export default function FlowPoolEditor({
  label,
  rows,
  onChange,
  state,
}: {
  label: "Landing" | "Offer";
  rows: FlowPoolEntry[];
  onChange: (next: FlowPoolEntry[]) => void;
  state?: string;
}) {
  const update = (index: number, patch: Partial<FlowPoolEntry>) =>
    onChange(rows.map((row, current) => (current === index ? { ...row, ...patch } : row)));
  return (
    <fieldset className="space-y-2 rounded border border-[var(--tc-border)] p-3" aria-label={`${label} pool`}>
      <legend className="px-1 text-sm font-medium">{label === "Landing" ? "Landing pages" : "Offers"}</legend>
      <p className="text-xs text-[var(--tc-muted)]">
        Independent relative weights. Zero keeps a target in the draft. Maximum 50 targets.
      </p>
      {rows.length === 0 && (
        <p className="text-sm text-[var(--tc-muted)]">No {label.toLowerCase()} targets in this draft.</p>
      )}
      {rows.map((row, index) => (
        <div key={index} className="flex flex-wrap items-end gap-2">
          <label className="min-w-0 basis-full space-y-1 text-xs md:basis-0 md:flex-1">
            <span>{label} target</span>
            <RelationSelect
              label={`${label} pool ${index + 1} target`}
              entity={label === "Landing" ? "landings" : "offers"}
              value={row.target}
              state={state}
              onChange={(target) => update(index, { target })}
              emptyLabel={`Choose a ${label.toLowerCase()}`}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span>Weight</span>
            <input
              aria-label={`${label} pool ${index + 1} weight`}
              type="number"
              min={0}
              max={10000}
              step={1}
              className="tc-input w-20"
              value={row.weight}
              onChange={(event) => update(index, { weight: Number(event.target.value) })}
            />
          </label>
          <label className="space-y-1 text-xs">
            <span>Position</span>
            <input
              aria-label={`${label} pool ${index + 1} position`}
              type="number"
              min={0}
              max={10000}
              step={1}
              className="tc-input w-20"
              value={row.position}
              onChange={(event) => update(index, { position: Number(event.target.value) })}
            />
          </label>
          <button
            type="button"
            className="tc-btn"
            aria-label={`Remove ${label} pool ${index + 1}`}
            onClick={() => onChange(rows.filter((_, current) => current !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <button
        type="button"
        className="tc-btn"
        aria-label={`Add ${label} to pool`}
        disabled={rows.length >= 50}
        onClick={() => onChange([...rows, { target: "", weight: 100, position: rows.length }])}
      >
        Add {label.toLowerCase()}
      </button>
    </fieldset>
  );
}
