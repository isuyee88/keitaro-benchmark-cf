/**
 * @module web/src/components/entity-list/EntityColumnsPopover
 * Column visibility, search, reset, and drag/button reorder popover for MantineEntityList.
 */
import { ActionIcon, Button, Checkbox, Group, Popover, Stack, TextInput, Tooltip } from "@mantine/core";

import DragHandle from "../../components/DragHandle";
import { Icon } from "../../components/icons";
import { popupZIndex } from "../../lib/dialog-layer";
import type { EntityName } from "../../lib/entities";
import type { ListColumn } from "../../lib/entity-ui";
import i18n from "../../lib/i18n";
import { L } from "../../lib/ui-label";
import type { useColumnReorder } from "../../lib/use-column-reorder";

/** Props for `EntityColumnsPopover`. */
export interface EntityColumnsPopoverProps {
  name: EntityName;
  columnsOpen: boolean;
  setColumnsOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setColumnsDragging: React.Dispatch<React.SetStateAction<boolean>>;
  dialogDepth: number;
  columnsSearch: string;
  setColumnsSearch: (value: string) => void;
  visibleKeys: string[];
  filteredPickerColumns: ListColumn[];
  allFilteredPickerSelected: boolean;
  onSelectAll: (checked: boolean) => void;
  onToggleColumn: (key: string, checked: boolean) => void;
  onResetColumns: () => void;
  onMoveColumn: (fromKey: string, toKey: string) => void;
  pickerReorder: ReturnType<typeof useColumnReorder>;
  onPointerDownCapture: (event: React.PointerEvent<HTMLDivElement>) => void;
}

type ColumnPickerRowProps = {
  name: EntityName;
  column: ListColumn;
  position: number;
  visibleCount: number;
  visibleKeys: string[];
  pickerReorder: ReturnType<typeof useColumnReorder>;
  onToggleColumn: (key: string, checked: boolean) => void;
  onMoveColumn: (fromKey: string, toKey: string) => void;
};

type ColumnsPopoverDropdownProps = Omit<
  EntityColumnsPopoverProps,
  "columnsOpen" | "setColumnsOpen" | "setColumnsDragging" | "dialogDepth"
>;

function ColumnPickerRowActions({
  name,
  column,
  position,
  visibleCount,
  visibleKeys,
  pickerReorder,
  onMoveColumn,
}: Omit<ColumnPickerRowProps, "onToggleColumn">) {
  return (
    <>
      <ActionIcon
        size="md"
        variant="subtle"
        color="gray"
        className="tc-entity-column-grip"
        aria-label={i18n.t("ui.column.reorder", {
          label: L(column.label),
          defaultValue: `Reorder ${L(column.label)}`,
        })}
        title={L("Drag to reorder; Alt+↑ / Alt+↓")}
        data-testid={`${name}-column-grip-${column.key}`}
        data-drag-handle="true"
        {...pickerReorder.handleProps(column.key)}
      >
        <DragHandle />
      </ActionIcon>
      <ActionIcon
        size="xs"
        variant="subtle"
        color="gray"
        className="tc-column-picker-move"
        aria-label={`${L("Move left")} ${L(column.label)}`}
        data-testid={`${name}-column-left-${column.key}`}
        disabled={position === 0}
        onClick={() => onMoveColumn(column.key, visibleKeys[position - 1])}
      >
        <Icon name="chevron" width={12} height={12} className="rotate-90" />
      </ActionIcon>
      <ActionIcon
        size="xs"
        variant="subtle"
        color="gray"
        className="tc-column-picker-move"
        aria-label={`${L("Move right")} ${L(column.label)}`}
        data-testid={`${name}-column-right-${column.key}`}
        disabled={position === visibleCount - 1}
        onClick={() => onMoveColumn(column.key, visibleKeys[position + 1])}
      >
        <Icon name="chevron" width={12} height={12} className="-rotate-90" />
      </ActionIcon>
    </>
  );
}

function ColumnPickerRow({
  name,
  column,
  position,
  visibleCount,
  visibleKeys,
  pickerReorder,
  onToggleColumn,
  onMoveColumn,
}: ColumnPickerRowProps) {
  return (
    <Group
      gap={4}
      wrap="nowrap"
      className="tc-entity-column-row tc-column-picker-row"
      {...pickerReorder.headerProps(column.key)}
      data-column-key={column.key}
    >
      <Checkbox
        label={
          <span>
            {L(column.label)}
            {column.hint && (
              <span className="block text-xs" style={{ color: "var(--tc-text-muted)" }}>
                {L(column.hint)}
              </span>
            )}
          </span>
        }
        checked={position >= 0}
        data-testid={`${name}-column-option-${column.key}`}
        onChange={(event) => onToggleColumn(column.key, event.currentTarget.checked)}
      />
      {position >= 0 && (
        <ColumnPickerRowActions
          name={name}
          column={column}
          position={position}
          visibleCount={visibleCount}
          visibleKeys={visibleKeys}
          pickerReorder={pickerReorder}
          onMoveColumn={onMoveColumn}
        />
      )}
    </Group>
  );
}

function ColumnsPopoverHeader({ name, onResetColumns }: { name: EntityName; onResetColumns: () => void }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <span className="text-sm font-medium">{L("Columns")}</span>
      <Button
        size="xs"
        variant="subtle"
        aria-label={L("Reset")}
        data-testid={`${name}-columns-reset`}
        onClick={onResetColumns}
      >
        {L("Reset")}
      </Button>
    </div>
  );
}

function ColumnsPopoverDropdown({
  name,
  columnsSearch,
  setColumnsSearch,
  visibleKeys,
  filteredPickerColumns,
  allFilteredPickerSelected,
  onSelectAll,
  onToggleColumn,
  onResetColumns,
  onMoveColumn,
  pickerReorder,
  onPointerDownCapture,
}: ColumnsPopoverDropdownProps) {
  return (
    <Popover.Dropdown
      data-testid="column-picker-panel"
      p="sm"
      className="rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] shadow-lg"
      style={{ maxHeight: "calc(100dvh - 24px)", overflowY: "auto", overscrollBehavior: "contain" }}
      onPointerDownCapture={onPointerDownCapture}
    >
      <div data-testid={`${name}-columns-panel`}>
        <ColumnsPopoverHeader name={name} onResetColumns={onResetColumns} />
        <TextInput
          type="search"
          size="xs"
          aria-label={i18n.t("columnPicker.searchLabel", { defaultValue: "Search columns" })}
          placeholder={i18n.t("columnPicker.searchPlaceholder", { defaultValue: "Search..." })}
          data-testid={`${name}-column-search`}
          value={columnsSearch}
          onChange={(event) => setColumnsSearch(event.currentTarget.value)}
        />
        <Checkbox
          mt="xs"
          label={i18n.t("columnPicker.selectAll", { defaultValue: "Select All" })}
          checked={allFilteredPickerSelected}
          disabled={filteredPickerColumns.length === 0}
          data-testid={`${name}-column-select-all`}
          onChange={(event) => onSelectAll(event.currentTarget.checked)}
        />
        <Stack
          gap={4}
          mt="xs"
          data-testid="column-order-list"
          data-column-order-group
          onClickCapture={pickerReorder.onClickCapture}
        >
          {filteredPickerColumns.length === 0 && (
            <p className="text-sm text-[var(--tc-text-muted)]">
              {i18n.t("columnPicker.noMatch", { defaultValue: "No matching columns" })}
            </p>
          )}
          {filteredPickerColumns.map((column) => (
            <ColumnPickerRow
              key={column.key}
              name={name}
              column={column}
              position={visibleKeys.indexOf(column.key)}
              visibleCount={visibleKeys.length}
              visibleKeys={visibleKeys}
              pickerReorder={pickerReorder}
              onToggleColumn={onToggleColumn}
              onMoveColumn={onMoveColumn}
            />
          ))}
        </Stack>
      </div>
    </Popover.Dropdown>
  );
}

/**
 * Renders the Mantine Popover for toggling, searching, resetting, and reordering entity list columns.
 */
export function EntityColumnsPopover(props: EntityColumnsPopoverProps) {
  const { name, columnsOpen, setColumnsOpen, setColumnsDragging, dialogDepth } = props;
  return (
    <Popover
      opened={columnsOpen}
      onChange={(next) => {
        setColumnsOpen(next);
        if (!next) setColumnsDragging(false);
      }}
      position="bottom-end"
      width="min(320px, calc(100vw - 2rem))"
      withinPortal
      trapFocus
      returnFocus
      closeOnEscape={false}
      middlewares={{ flip: true, shift: { padding: 16 }, size: { padding: 16 } }}
      zIndex={popupZIndex(dialogDepth)}
      shadow="lg"
      id={`${name}-columns-popover`}
    >
      <Tooltip withinPortal label={L("Columns")}>
        <span data-testid="column-picker" className="inline-flex">
          <Popover.Target>
            <ActionIcon
              variant="default"
              size={30}
              aria-label={L("Columns")}
              data-testid={`${name}-columns`}
              onClick={() => setColumnsOpen((open) => !open)}
            >
              <Icon name="columns" width={15} height={15} />
            </ActionIcon>
          </Popover.Target>
        </span>
      </Tooltip>
      <ColumnsPopoverDropdown {...props} />
    </Popover>
  );
}
