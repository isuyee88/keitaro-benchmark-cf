/**
 * @module web/src/components/FlowPoolEditor
 * Weighted landing/offer target pool editor for Flow routing rules.
 */
import { Button, TextInput } from "@mantine/core";
import type { FlowPoolEntry } from "../lib/flow-pools";
import { EntityFavoritesBatchPicker } from "./FavoritesBatchPicker";
import RelationSelect from "./RelationSelect";
import { SliderNumberInput } from "./ui-blocks/barrel";

type PoolLabel = "Landing" | "Offer";

/**
 * #1148 D：一行 = 目标选择器 + 权重/位置 + 删除。
 *
 * 布局契约（e2e `relation-select.spec.ts` 「Flow rows and independent pools」按此验收）：
 * - 行内按**容器可用宽度**换行（容器查询 `@container` + `@2xl`），不按视口断点——整页编辑器在 768px
 *   仍展开 240px 侧栏，视口断点会把目标选择器压到 ~74px（#323 要求每个目标控件 ≥160px 可读）。
 * - 每个控件都是「标签在上、控件在下」的同一列结构并顶部对齐：目标选择器下方还有 Open/New 快捷
 *   链接，混用底部/居中对齐会让同一行的数字输入框中心错开（桌面端实测 11–22px）。
 */
function FlowPoolRow({
  label,
  row,
  index,
  state,
  onPatch,
  onRemove,
}: {
  label: PoolLabel;
  row: FlowPoolEntry;
  index: number;
  state?: string;
  onPatch: (patch: Partial<FlowPoolEntry>) => void;
  onRemove: () => void;
}) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      <label className="flex min-w-0 basis-full flex-col gap-1 text-xs @2xl:basis-0 @2xl:flex-1">
        <span>{label} target</span>
        <RelationSelect
          label={`${label} pool ${index + 1} target`}
          entity={label === "Landing" ? "landings" : "offers"}
          value={row.target}
          state={state}
          onChange={(target) => onPatch({ target })}
          emptyLabel={`Choose a ${label.toLowerCase()}`}
        />
      </label>
      <div className="flex flex-col gap-1 text-xs">
        <span>Weight</span>
        <SliderNumberInput
          ariaLabel={`${label} pool ${index + 1} weight`}
          min={0}
          max={10000}
          step={1}
          size="xs"
          className="w-24"
          value={row.weight}
          onChange={(weight) => onPatch({ weight })}
        />
      </div>
      <label className="flex flex-col gap-1 text-xs">
        <span>Position</span>
        <TextInput
          aria-label={`${label} pool ${index + 1} position`}
          type="number"
          min={0}
          max={10000}
          step={1}
          size="xs"
          className="w-20"
          value={row.position}
          onChange={(event) => onPatch({ position: Number(event.currentTarget.value) })}
        />
      </label>
      {/* 与「标签在上」的列同高：占位标签让 Remove 与各输入框同一水平线（纯装饰，读屏忽略）。 */}
      <div className="flex flex-col gap-1 text-xs">
        <span aria-hidden="true" className="select-none">
          &nbsp;
        </span>
        <Button
          type="button"
          variant="default"
          size="xs"
          aria-label={`Remove ${label} pool ${index + 1}`}
          onClick={onRemove}
        >
          Remove
        </Button>
      </div>
    </div>
  );
}

/** Weighted landing/offer target pool editor for a Flow draft. */
export default function FlowPoolEditor({
  label,
  rows,
  onChange,
  state,
}: {
  label: PoolLabel;
  rows: FlowPoolEntry[];
  onChange: (next: FlowPoolEntry[]) => void;
  state?: string;
}) {
  const update = (index: number, patch: Partial<FlowPoolEntry>) =>
    onChange(rows.map((row, current) => (current === index ? { ...row, ...patch } : row)));
  return (
    <fieldset
      className="@container space-y-2 rounded border border-[var(--tc-border)] p-3"
      aria-label={`${label} pool`}
    >
      <legend className="px-1 text-sm font-medium">{label === "Landing" ? "Landing pages" : "Offers"}</legend>
      <p className="text-xs text-[var(--tc-muted)]">
        Independent relative weights. Zero keeps a target in the draft. Maximum 50 targets.
      </p>
      {rows.length === 0 && (
        <p className="text-sm text-[var(--tc-muted)]">No {label.toLowerCase()} targets in this draft.</p>
      )}
      {rows.map((row, index) => (
        <FlowPoolRow
          key={index}
          label={label}
          row={row}
          index={index}
          state={state}
          onPatch={(patch) => update(index, patch)}
          onRemove={() => onChange(rows.filter((_, current) => current !== index))}
        />
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="default"
          size="xs"
          aria-label={`Add ${label} to pool`}
          disabled={rows.length >= 50}
          onClick={() => onChange([...rows, { target: "", weight: 100, position: rows.length }])}
        >
          Add {label.toLowerCase()}
        </Button>
        <EntityFavoritesBatchPicker
          kind={label === "Landing" ? "landings" : "offers"}
          existingTargets={rows.map((r) => r.target)}
          maxRemaining={Math.max(0, 50 - rows.length)}
          onBatchAttach={(ids) => {
            const nextRows = ids.map((target, idx) => ({
              target,
              weight: 100,
              position: rows.length + idx,
            }));
            onChange([...rows, ...nextRows].slice(0, 50));
          }}
        />
      </div>
    </fieldset>
  );
}
