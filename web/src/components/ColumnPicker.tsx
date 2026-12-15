import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Popover } from "@mantine/core";
import { Icon } from "./icons";
import DragHandle from "./DragHandle";
import { orderedColumns } from "../lib/column-order";
import { useColumnReorder } from "../lib/use-column-reorder";
import { useEscapeLayer } from "../lib/dialog-layer";

export interface PickerColumn<K extends string> {
  key: K;
  label: string;
  missing?: boolean;
}

/** 列显隐设置（齿轮）。走 Mantine Popover（Portal + 外点关闭 + Esc + 碰撞翻转），点选即时生效并持久化。 */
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
  useEscapeLayer(() => setOpen(false), open);
  const selected = orderedColumns(columns, visible);
  const ordered = [...selected, ...columns.filter((column) => !visible.includes(column.key))];
  const filtered = ordered.filter((c) => c.label.toLowerCase().includes(search.trim().toLowerCase()));
  const reorder = useColumnReorder(visible, (keys) => (onReorder ?? onChange)?.(keys));
  const allSelected = filtered.length > 0 && filtered.every((c) => visible.includes(c.key));
  return (
    <Popover
      opened={open}
      onChange={setOpen}
      position={align === "start" ? "bottom-start" : "bottom-end"}
      withinPortal
      zIndex={350}
      middlewares={{ flip: true, shift: { padding: 12 } }}
      shadow="lg"
    >
      <Popover.Target>
        <button
          type="button"
          aria-label={label}
          aria-expanded={open}
          className="tc-btn tc-icon-btn block cursor-pointer"
          data-testid="column-picker"
          onClick={() => setOpen((current) => !current)}
        >
          <Icon name="gear" width={18} height={18} className="mx-auto text-[var(--tc-text-muted)]" />
        </button>
      </Popover.Target>
      <Popover.Dropdown
        /* #474：面板自身的稳定 testid——结构化定位（.. > div）会随状态变化匹配到别的 div。 */
        data-testid="column-picker-panel"
        p="sm"
        className="w-80 max-w-[calc(100vw-2rem)] border border-[var(--tc-border)] bg-[var(--tc-surface)]"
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
      </Popover.Dropdown>
    </Popover>
  );
}
