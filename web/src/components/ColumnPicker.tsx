import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import DragHandle from "./DragHandle";
import { orderedColumns } from "../lib/column-order";
import { useColumnReorder } from "../lib/use-column-reorder";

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
  onChange,
  onReorder,
  onReset,
  label = "列设置",
  align = "end",
}: {
  columns: Array<PickerColumn<K>>;
  visible: K[];
  onToggle: (key: K) => void;
  onChange?: (keys: K[]) => void;
  onReorder?: (keys: K[]) => void;
  onReset: () => void;
  label?: string;
  align?: "start" | "end";
}) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [panelLeft, setPanelLeft] = useState<number>();
  const anchorRef = useRef<HTMLDetailsElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!anchor || !panel) return;
    const position = () => {
      const bounds = anchor.getBoundingClientRect();
      const width = panel.offsetWidth;
      const desired = align === "start" ? bounds.left : bounds.right - width;
      // Toolbar wrapping can put either alignment beside a viewport edge.
      const left = Math.max(16, Math.min(desired, document.documentElement.clientWidth - width - 16));
      setPanelLeft(left - bounds.left);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(anchor);
    observer.observe(panel);
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open, align]);
  const selected = orderedColumns(columns, visible);
  const ordered = [...selected, ...columns.filter((column) => !visible.includes(column.key))];
  const filtered = ordered.filter((c) => c.label.toLowerCase().includes(search.trim().toLowerCase()));
  const reorder = useColumnReorder(visible, (keys) => (onReorder ?? onChange)?.(keys));
  const allSelected = filtered.length > 0 && filtered.every((c) => visible.includes(c.key));
  return (
    <details
      ref={anchorRef}
      className="relative"
      /* #447：受控 open——非受控时父层重渲染（如窄视口关侧栏后全选列）会把面板关掉，
         用户刚点的选择随即看不见了。 */
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary
        aria-label={label}
        className="tc-btn tc-icon-btn block cursor-pointer list-none [&::-webkit-details-marker]:hidden"
        data-testid="column-picker"
      >
        <Icon name="gear" width={18} height={18} className="mx-auto text-[var(--tc-text-muted)]" />
      </summary>
      <div
        /* #474：面板自身的稳定 testid——结构化定位（.. > div）会随状态变化匹配到别的 div。 */
        data-testid="column-picker-panel"
        ref={panelRef}
        style={panelLeft === undefined ? undefined : { left: panelLeft, right: "auto" }}
        className={`absolute ${align === "start" ? "left-0" : "right-0"} top-10 z-30 w-80 max-w-[calc(100vw-2rem)] rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-3 shadow-lg`}
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-sm font-medium">Columns selector</span>
          <button type="button" className="text-xs text-[var(--tc-link)]" onClick={onReset}>
            Reset
          </button>
        </div>
        <input
          type="search"
          aria-label="Search columns"
          data-testid="column-search"
          placeholder="Search..."
          className="tc-input mb-2 w-full"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {onChange && (
          <label className="mb-2 flex items-center gap-2 border-b border-[var(--tc-border)] pb-2 text-sm">
            <input
              type="checkbox"
              checked={allSelected}
              disabled={filtered.length === 0}
              onChange={() => {
                const keys = new Set(filtered.map((c) => c.key));
                onChange(
                  allSelected
                    ? visible.filter((key) => !keys.has(key))
                    : [...visible, ...filtered.filter((c) => !visible.includes(c.key)).map((c) => c.key)],
                );
              }}
            />
            Select All
          </label>
        )}
        <div className="max-h-72 space-y-1 overflow-y-auto" data-testid="column-order-list" data-column-order-group>
          {filtered.length === 0 && <p className="text-sm text-[var(--tc-text-muted)]">No matching columns</p>}
          {filtered.map((c) => (
            <div
              key={c.key}
              {...reorder.headerProps(c.key)}
              className={`flex items-center gap-2 text-sm ${reorder.over === c.key ? "bg-[var(--tc-active)]" : ""}`}
            >
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input
                  type="checkbox"
                  aria-label={c.label}
                  /* #474：稳定 testid，令 e2e 与列标签语言解耦。 */
                  data-testid={`col-toggle-${c.key}`}
                  checked={visible.includes(c.key)}
                  onChange={() => onToggle(c.key)}
                />
                <span className={c.missing ? "text-[var(--tc-text-muted)]" : ""}>{c.label}</span>
                {c.missing && <span className="text-[10px] text-[var(--tc-text-faint)]">not captured</span>}
              </label>
              {visible.includes(c.key) && (onReorder || onChange) && (
                <button
                  type="button"
                  className="tc-drag-handle"
                  aria-label={t("ui.column.reorder", { label: c.label, defaultValue: `调整列序 ${c.label}` })}
                  title="Drag to reorder; Alt+↑ / Alt+↓"
                  {...reorder.handleProps(c.key)}
                >
                  <DragHandle />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}
