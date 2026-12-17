/**
 * @module web/src/components/ColumnPicker
 * 表格列显隐与拖拽排序选择器：基于 Mantine Popover + Checkbox + ActionIcon，
 * 支持搜索过滤、全选/反选、拖拽重排与移动端左右移按钮。
 */
import { useContext, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ActionIcon, Button, Checkbox, Popover, TextInput } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { Icon } from "./icons";
import DragHandle from "./DragHandle";
import { moveColumn, orderedColumns } from "../lib/column-order";
import { DialogDepth, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";
import { useColumnReorder } from "../lib/use-column-reorder";

/**
 * 列选择器中的单个可选列描述。
 */
export interface PickerColumn<K extends string> {
  key: K;
  label: string;
  missing?: boolean;
}

/**
 * 列显隐设置（columns 图标，对齐 #1641 样式基线）。
 * #1545：从手写 details/summary + absolute 面板收敛到 Mantine Popover：
 * - withinPortal + Floating UI flip/shift，面板不再被表格 overflow 容器裁剪，375/390 下贴边不溢出；
 * - 外点/Esc 关闭、关闭后焦点回触发按钮（returnFocus）；触发按钮暴露 aria-haspopup/expanded/controls；
 * - 点选即时生效并持久化；列搜索、全选、拖拽排序（useColumnReorder）能力全部保留。
 */
export default function ColumnPicker<K extends string>({
  columns,
  visible,
  onToggle,
  onChange,
  onReorder,
  onReset,
  label,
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
  const resolvedLabel = label ?? t("common.columnSettings", { defaultValue: "Column settings" });
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const depth = useContext(DialogDepth);
  const close = () => {
    setOpen(false);
    setDragging(false);
  };
  // Esc 作为栈顶浮层独占：先收起面板，不惊动下层整页编辑器/Modal。
  // 拖拽进行中让位给 useColumnReorder 的 Escape（取消拖拽、保留面板，e2e column-order 契约）。
  useEscapeLayer(close, open && !dragging);
  useEffect(() => {
    if (!dragging) return;
    const stop = () => setDragging(false);
    window.addEventListener("pointerup", stop, true);
    window.addEventListener("pointercancel", stop, true);
    return () => {
      window.removeEventListener("pointerup", stop, true);
      window.removeEventListener("pointercancel", stop, true);
    };
  }, [dragging]);
  const onPanelPointerDownCapture = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    // 与 useColumnReorder 的拖拽起点判定对齐：输入/选择控件与分隔条不触发拖拽。
    if (target.closest("input,select,textarea,[role='separator']")) return;
    if (target.closest("[data-column-key]")) setDragging(true);
  };
  const selected = orderedColumns(columns, visible);
  const ordered = [...selected, ...columns.filter((column) => !visible.includes(column.key))];
  const filtered = ordered.filter((c) => c.label.toLowerCase().includes(search.trim().toLowerCase()));
  const reorder = useColumnReorder(visible, (keys) => (onReorder ?? onChange)?.(keys));
  const applyReorder = onReorder ?? onChange;
  const allSelected = filtered.length > 0 && filtered.every((c) => visible.includes(c.key));
  const someSelected = filtered.some((c) => visible.includes(c.key));
  const selectAllRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelected && !allSelected;
    }
  }, [someSelected, allSelected]);
  return (
    <Popover
      /* #447：受控 open——非受控时父层重渲染（如窄视口关侧栏后全选列）会把面板关掉，
         用户刚点的选择随即看不见了。 */
      opened={open}
      onChange={(next) => {
        setOpen(next);
        if (!next) setDragging(false);
      }}
      position={align === "start" ? "bottom-start" : "bottom-end"}
      width="min(320px, calc(100vw - 2rem))"
      withinPortal
      trapFocus
      returnFocus
      closeOnEscape={false}
      middlewares={{ flip: true, shift: { padding: 16 }, size: { padding: 16 } }}
      zIndex={popupZIndex(depth)}
      shadow="lg"
    >
      <Popover.Target>
        <ActionIcon
          variant="default"
          size="input-sm"
          aria-label={resolvedLabel}
          data-testid="column-picker"
          onClick={() => {
            if (open) close();
            else setOpen(true);
          }}
        >
          <Icon name="columns" width={18} height={18} className="text-[var(--tc-text-muted)]" />
        </ActionIcon>
      </Popover.Target>
      <Popover.Dropdown
        /* #474：面板自身的稳定 testid——结构化定位（.. > div）会随状态变化匹配到别的 div。 */
        data-testid="column-picker-panel"
        p="sm"
        className="rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] shadow-lg"
        style={{ maxHeight: "calc(100dvh - 24px)", overflowY: "auto", overscrollBehavior: "contain" }}
        onPointerDownCapture={onPanelPointerDownCapture}
      >
        <div className="mb-2 flex items-center justify-between">
          <span className="text-sm font-medium">{t("columnPicker.title", { defaultValue: "Columns selector" })}</span>
          <Button type="button" size="xs" variant="subtle" onClick={onReset}>
            {t("columnPicker.reset", { defaultValue: "Reset" })}
          </Button>
        </div>
        <TextInput
          type="search"
          size="sm"
          aria-label={t("columnPicker.searchLabel", { defaultValue: "Search columns" })}
          data-testid="column-search"
          placeholder={t("columnPicker.searchPlaceholder", { defaultValue: "Search..." })}
          className="mb-2"
          value={search}
          onChange={(event) => setSearch(event.currentTarget.value)}
        />
        {onChange && (
          <Checkbox
            ref={selectAllRef}
            className="tc-column-picker-select-all mb-2 border-b border-[var(--tc-border)] pb-2"
            classNames={{ input: "tc-check-hit" }}
            size="sm"
            checked={allSelected}
            indeterminate={someSelected && !allSelected}
            disabled={filtered.length === 0}
            label={t("columnPicker.selectAll", { defaultValue: "Select All" })}
            onChange={() => {
              const keys = new Set(filtered.map((c) => c.key));
              onChange(
                allSelected
                  ? visible.filter((key) => !keys.has(key))
                  : [...visible, ...filtered.filter((c) => !visible.includes(c.key)).map((c) => c.key)],
              );
            }}
          />
        )}
        <div className="max-h-72 space-y-1 overflow-y-auto" data-testid="column-order-list" data-column-order-group>
          {filtered.length === 0 && (
            <p className="text-sm text-[var(--tc-text-muted)]">
              {t("columnPicker.noMatch", { defaultValue: "No matching columns" })}
            </p>
          )}
          {filtered.map((c) => (
            <div
              key={c.key}
              {...reorder.headerProps(c.key)}
              className={`tc-column-picker-row flex items-center gap-2 text-sm ${reorder.over === c.key ? "bg-[var(--tc-active)]" : ""}`}
            >
              <Checkbox
                classNames={{ root: "min-w-0 flex-1", input: "tc-check-hit" }}
                size="sm"
                aria-label={c.label}
                /* #474：稳定 testid，令 e2e 与列标签语言解耦。 */
                data-testid={`col-toggle-${c.key}`}
                checked={visible.includes(c.key)}
                onChange={() => onToggle(c.key)}
                label={
                  <span className="flex items-center gap-2">
                    <span className={c.missing ? "text-[var(--tc-text-muted)]" : ""}>{c.label}</span>
                    {c.missing && (
                      <span
                        className="text-xs text-[var(--tc-text-muted)]"
                        title={t("columnPicker.notCapturedHint", { defaultValue: "Not collected by this log source" })}
                      >
                        {t("columnPicker.notCaptured", { defaultValue: "not captured" })}
                      </span>
                    )}
                  </span>
                }
              />
              {visible.includes(c.key) && (onReorder || onChange) && (
                <>
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size="md"
                    className="tc-drag-handle"
                    data-drag-handle="true"
                    aria-label={t("ui.column.reorder", { label: c.label, defaultValue: "Reorder {{label}}" })}
                    title={t("columnPicker.reorderHint", { defaultValue: "Drag to reorder; Alt+↑ / Alt+↓" })}
                    {...reorder.handleProps(c.key)}
                  >
                    <DragHandle />
                  </ActionIcon>
                  {/* #1541：触摸端/窄屏隐藏拖拽握柄，改用左右移按钮作为可访问的列重排替代路径。 */}
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size="md"
                    className="tc-column-picker-move"
                    aria-label={`${t("ui.Move left", { defaultValue: "Move left" })} ${c.label}`}
                    data-testid={`col-move-left-${c.key}`}
                    disabled={visible.indexOf(c.key) === 0}
                    onClick={() => {
                      const position = visible.indexOf(c.key);
                      const target = visible[position - 1];
                      if (target) applyReorder?.(moveColumn(visible, c.key, target));
                    }}
                  >
                    <Icon name="chevron" width={12} height={12} className="rotate-90" />
                  </ActionIcon>
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    size="md"
                    className="tc-column-picker-move"
                    aria-label={`${t("ui.Move right", { defaultValue: "Move right" })} ${c.label}`}
                    data-testid={`col-move-right-${c.key}`}
                    disabled={visible.indexOf(c.key) === visible.length - 1}
                    onClick={() => {
                      const position = visible.indexOf(c.key);
                      const target = visible[position + 1];
                      if (target) applyReorder?.(moveColumn(visible, c.key, target));
                    }}
                  >
                    <Icon name="chevron" width={12} height={12} className="-rotate-90" />
                  </ActionIcon>
                </>
              )}
            </div>
          ))}
        </div>
      </Popover.Dropdown>
    </Popover>
  );
}
