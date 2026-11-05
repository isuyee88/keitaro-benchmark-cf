import { Icon } from "./icons";

export interface PickerColumn<K extends string> {
  key: K;
  label: string;
  missing?: boolean;
}

/** 列显隐设置（齿轮）。用 details 保持键盘可达；点选即时生效并持久化。 */
export default function ColumnPicker<K extends string>({
  columns,
  visible,
  onToggle,
  onReset,
  label = "列设置",
}: {
  columns: Array<PickerColumn<K>>;
  visible: K[];
  onToggle: (key: K) => void;
  onReset: () => void;
  label?: string;
}) {
  return (
    <details className="relative">
      <summary
        aria-label={label}
        className="tc-btn tc-icon-btn block cursor-pointer list-none [&::-webkit-details-marker]:hidden"
        data-testid="column-picker"
      >
        <Icon name="gear" width={18} height={18} className="mx-auto text-[var(--tc-text-muted)]" />
      </summary>
      <div className="absolute right-0 top-10 z-30 w-64 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3 shadow-lg">
        <div className="mb-2 flex items-center justify-between">
          <span className="text-sm font-medium">Columns</span>
          <button type="button" className="text-xs text-[var(--tc-link)]" onClick={onReset}>
            Reset
          </button>
        </div>
        <div className="max-h-72 space-y-1 overflow-y-auto">
          {columns.map((c) => (
            <label key={c.key} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={visible.includes(c.key)} onChange={() => onToggle(c.key)} />
              <span className={c.missing ? "text-[var(--tc-text-muted)]" : ""}>{c.label}</span>
              {c.missing && <span className="text-[10px] text-[var(--tc-text-faint)]">not captured</span>}
            </label>
          ))}
        </div>
      </div>
    </details>
  );
}
