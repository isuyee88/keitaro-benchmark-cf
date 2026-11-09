import type { FlowPoolEntry } from "../lib/flow-pools";

export default function FlowPoolEditor({
  label,
  rows,
  options,
  onChange,
}: {
  label: "Landing" | "Offer";
  rows: FlowPoolEntry[];
  options: Array<{ value: string; label: string }>;
  onChange: (next: FlowPoolEntry[]) => void;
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
          <label className="min-w-0 flex-1 space-y-1 text-xs">
            <span>{label} target</span>
            <select
              aria-label={`${label} pool ${index + 1} target`}
              className="tc-select w-full"
              value={row.target}
              onChange={(event) => update(index, { target: event.target.value })}
            >
              <option value="">Choose a {label.toLowerCase()}</option>
              {options.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
              {row.target && !options.some((option) => option.value === row.target) && (
                <option value={row.target}>{row.target} (unavailable)</option>
              )}
            </select>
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
