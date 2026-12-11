import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Combobox, ScrollArea, TextInput, useCombobox } from "@mantine/core";
import { Link } from "react-router";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import {
  createEntity,
  ENTITY_CONFIGS,
  getEntity,
  listEntitiesPage,
  type EntityName,
  type EntityRow,
} from "../lib/entities";
import { useEscapeLayer } from "../lib/dialog-layer";
import { refreshEntityCache } from "../lib/entity-cache";
import { canSelectEntityReference } from "../lib/entity-reference";
import Modal from "./Modal";

const PAGE_SIZE = 50;
const creatable = new Set<EntityName>(["groups", "sources", "domains"]);
const rowLabel = (entity: EntityName, row: EntityRow) =>
  String((entity === "domains" ? row.hostname : row.name) ?? row.id);

export default function RelationSelect({
  entity,
  label,
  value,
  onChange,
  disabled = false,
  campaignId,
  state,
  excludeIds = [],
  valueKey = "id",
  allowCreate = false,
  allowEntityLinks = true,
  testId,
  emptyLabel = "—",
}: {
  entity: EntityName;
  label: string;
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  campaignId?: string;
  state?: string;
  excludeIds?: readonly string[];
  valueKey?: "id" | "name";
  allowCreate?: boolean;
  /** Show "Open" (edit selected) and "New" (create a new entity in its own editor) links. */
  allowEntityLinks?: boolean;
  testId?: string;
  emptyLabel?: string;
}) {
  const client = useQueryClient();
  const id = useId();
  const listId = `${id}-options`;
  const restoringFocus = useRef(false);
  const hadCreateOpen = useRef(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const singular = ENTITY_CONFIGS[entity].singular;
  const dropdownOpen = open && !disabled;
  const combobox = useCombobox({
    opened: dropdownOpen,
    onOpenedChange: setOpen,
    onDropdownClose: () => {
      setQuery("");
      setSearch("");
    },
    loop: false,
  });
  const { closeDropdown, openDropdown, resetSelectedOption, selectOption, getSelectedOptionIndex, targetRef } =
    combobox;

  useEffect(() => {
    if (createOpen) {
      hadCreateOpen.current = true;
    } else if (hadCreateOpen.current) {
      hadCreateOpen.current = false;
      restoringFocus.current = true;
      targetRef.current?.focus();
      restoringFocus.current = false;
    }
  }, [createOpen, targetRef]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  const pages = useInfiniteQuery({
    queryKey: ["entities", entity, "relation", { search, campaignId, state }],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      listEntitiesPage(entity, {
        search,
        campaignId,
        state,
        limit: PAGE_SIZE,
        offset: pageParam,
        sort: "id",
        order: "asc",
        signal,
      }),
    getNextPageParam: (last, _pages, offset) => {
      const next = offset + last.rows.length;
      return last.rows.length > 0 && next < last.total && next <= 100_000 ? next : undefined;
    },
    enabled: dropdownOpen,
    retry: false,
    staleTime: 30_000,
  });
  const detail = useQuery({
    queryKey: ["entity", entity, value],
    queryFn: ({ signal }) => getEntity(entity, value, signal),
    enabled: Boolean(value) && valueKey === "id",
    retry: false,
  });
  const rows = (pages.data?.pages.flatMap((page) => page.rows) ?? []).filter(
    (row, index, all) =>
      canSelectEntityReference(row, state) &&
      !excludeIds.includes(String(row.id)) &&
      all.findIndex((candidate) => candidate[valueKey] === row[valueKey]) === index,
  );
  const selectedLabel = valueKey === "name" ? value : detail.data ? rowLabel(entity, detail.data) : value;
  const canPin =
    Boolean(value) &&
    !excludeIds.includes(value) &&
    canSelectEntityReference(detail.data, state) &&
    (!campaignId || detail.data?.campaign_id === campaignId);
  const searching = query.trim() !== search;
  const items = searching
    ? []
    : [
        ...(query.trim() ? [] : [{ optionValue: "clear", value: "", label: emptyLabel }]),
        ...(!query.trim() && canPin && !rows.some((row) => String(row[valueKey]) === value)
          ? [{ optionValue: `entity:${value}`, value, label: selectedLabel }]
          : []),
        ...rows.map((row) => {
          const reference = String(row[valueKey] ?? "");
          return { optionValue: `entity:${reference}`, value: reference, label: rowLabel(entity, row) };
        }),
      ];
  const itemsByOption = new Map(items.map((item) => [item.optionValue, item]));
  const optionOrder = JSON.stringify(items.map((item) => item.optionValue));
  const previousOptions = useRef({ context: "", keys: [] as string[] });
  const optionContext = JSON.stringify([dropdownOpen, query, search, entity, campaignId, state]);

  useLayoutEffect(() => {
    const keys: string[] = JSON.parse(optionOrder);
    const previous = previousOptions.current;
    const activeKey = previous.keys[getSelectedOptionIndex()];
    const nextIndex = activeKey == null ? -1 : keys.indexOf(activeKey);
    previousOptions.current = { context: optionContext, keys };
    if (dropdownOpen && previous.context === optionContext && nextIndex >= 0) {
      selectOption(nextIndex);
      const optionId = targetRef.current?.ownerDocument
        .getElementById(listId)
        ?.querySelector("[data-combobox-selected]")?.id;
      if (optionId) targetRef.current?.setAttribute("aria-activedescendant", optionId);
      return;
    }
    resetSelectedOption();
    targetRef.current?.removeAttribute("aria-activedescendant");
  }, [
    dropdownOpen,
    optionContext,
    optionOrder,
    resetSelectedOption,
    selectOption,
    getSelectedOptionIndex,
    targetRef,
    listId,
  ]);

  // Mantine 9.9 keeps keyboard ARIA state inside Target, separate from store actions such as hover and reset.
  // Expose the option returned by the store so the cursor and aria-activedescendant always move together.
  const exposeActiveOption = (optionId: string | null) => {
    if (optionId) targetRef.current?.setAttribute("aria-activedescendant", optionId);
    else targetRef.current?.removeAttribute("aria-activedescendant");
  };
  const choose = (next: string) => {
    onChange(next);
    closeDropdown();
  };
  // #1148：下拉是当前最上层可交互浮层，展开期间注册到 dialog 栈；Escape 由本层消费（收起下拉、还原选中值）。
  // 否则整页/子弹窗在 window capture 级抢走 Escape 并直接关闭编辑器（见 lib/dialog-layer.ts）。
  useEscapeLayer(() => closeDropdown("keyboard"), dropdownOpen);
  const create = useMutation({
    mutationFn: () =>
      createEntity(
        entity,
        entity === "domains"
          ? { hostname: draft.trim() }
          : { name: draft.trim(), ...(entity === "sources" ? { type: "manual" } : {}) },
      ),
    onSuccess: async (row) => {
      await refreshEntityCache(client, entity);
      client.setQueryData(["entity", entity, row.id], row);
      choose(String(row[valueKey] ?? ""));
      setCreateOpen(false);
      setDraft("");
    },
  });
  const dismissCreate = () => {
    if (create.isPending) return;
    setCreateOpen(false);
    create.reset();
  };

  return (
    <div className="relative min-w-0 flex-1">
      <Combobox
        store={combobox}
        zIndex={360}
        withinPortal
        keepMounted={false}
        onOptionSubmit={(optionValue) => {
          const item = itemsByOption.get(optionValue);
          if (item) choose(item.value);
        }}
      >
        <Combobox.Target
          withExpandedAttribute
          withKeyboardNavigation={false}
          aria-expanded={dropdownOpen}
          aria-controls={dropdownOpen ? listId : undefined}
        >
          <TextInput
            aria-label={label}
            aria-autocomplete="list"
            aria-describedby={detail.isError ? `${id}-detail-error` : undefined}
            data-testid={testId}
            disabled={disabled}
            placeholder={`Search ${ENTITY_CONFIGS[entity].title.toLowerCase()}…`}
            value={dropdownOpen ? query : selectedLabel}
            onFocus={() => {
              if (!restoringFocus.current) openDropdown();
            }}
            onClick={() => openDropdown("mouse")}
            onChange={(event) => {
              setQuery(event.target.value);
              openDropdown();
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (!dropdownOpen) {
                  openDropdown("keyboard");
                  // The portaled options mount after the keyboard opens the dropdown.
                  window.requestAnimationFrame(() => {
                    if (
                      targetRef.current?.getAttribute("aria-expanded") === "true" &&
                      combobox.getSelectedOptionIndex() === -1
                    ) {
                      exposeActiveOption(combobox.selectFirstOption());
                    }
                  });
                  return;
                }
                if (!items.length) return;
                if (combobox.getSelectedOptionIndex() === -1) exposeActiveOption(combobox.selectFirstOption());
                else if (event.key === "ArrowDown") exposeActiveOption(combobox.selectNextOption());
                else exposeActiveOption(combobox.selectPreviousOption());
              } else if (event.key === "Enter" && dropdownOpen) {
                event.preventDefault();
                if (!searching && !pages.isFetching) combobox.clickSelectedOption();
              } else if (event.key === "Tab") closeDropdown("keyboard");
            }}
          />
        </Combobox.Target>
        <Combobox.Dropdown p={0}>
          <ScrollArea.Autosize mah={256} type="scroll">
            <Combobox.Options id={listId} aria-label={`${label} options`}>
              {(searching || pages.isLoading) && (
                <p role="status" className="px-3 py-2 text-sm">
                  Loading {ENTITY_CONFIGS[entity].title.toLowerCase()}…
                </p>
              )}
              {items.map((item, index) => (
                <Combobox.Option
                  key={item.optionValue}
                  value={item.optionValue}
                  active={item.value === value}
                  // WAI-ARIA 1.2 单选 listbox：选中态只能由 aria-selected 表达。
                  // Mantine Combobox.Option 只输出 data-combobox-active / data-combobox-selected，
                  // 从不输出 aria-selected（#874 迁移丢失的旧实现语义），因此这里显式补齐；
                  // 键盘光标（selected/active）继续用 data 标记，不参与 aria-selected。
                  aria-selected={item.value === value}
                  onMouseMove={(event) => {
                    if (combobox.getSelectedOptionIndex() === index) return;
                    combobox.selectOption(index);
                    exposeActiveOption(event.currentTarget.id);
                  }}
                >
                  <div className="flex w-full items-baseline justify-between gap-3 text-sm">
                    <span>{item.label}</span>
                    {item.value && valueKey === "id" && (
                      <span className="text-xs text-[var(--tc-text-muted)]">#{item.value}</span>
                    )}
                  </div>
                </Combobox.Option>
              ))}
              {!searching && !pages.isLoading && !pages.isError && rows.length === 0 && (
                <Combobox.Empty>No matching {singular.toLowerCase()}</Combobox.Empty>
              )}
              {pages.isError && (
                <div className="px-3 py-2 text-sm">
                  <p role="alert" className="text-[var(--tc-neg)]">
                    {(pages.error as Error).message}
                  </p>
                  <button
                    type="button"
                    className="tc-link"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void (pages.isFetchNextPageError ? pages.fetchNextPage() : pages.refetch())}
                  >
                    Retry
                  </button>
                </div>
              )}
              {!searching && pages.hasNextPage && !pages.isFetchNextPageError && (
                // 分页动作必须在 listbox 内（与 Retry 同处一条下拉列表）：#874 迁移把下拉拆成
                // Combobox.Options + 兄弟节点后，「Load more」掉出了 role=listbox 容器，
                // 验收契约（#292）要求下拉内的分页/重试控件仍在同一个列表容器里可得。
                <button
                  type="button"
                  className="tc-link w-full px-3 py-2 text-left text-sm"
                  disabled={pages.isFetchingNextPage}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void pages.fetchNextPage()}
                >
                  {pages.isFetchingNextPage ? "Loading…" : "Load more"}
                </button>
              )}
            </Combobox.Options>
          </ScrollArea.Autosize>
          {allowCreate && creatable.has(entity) && (
            <button
              type="button"
              className="tc-link w-full border-t border-[var(--tc-border)] px-3 py-2 text-left text-sm"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                setDraft(query.trim());
                closeDropdown("mouse");
                create.reset();
                setCreateOpen(true);
              }}
            >
              Create {singular}
            </button>
          )}
        </Combobox.Dropdown>
      </Combobox>
      {allowEntityLinks && (value || !creatable.has(entity)) && (
        <div
          className="mt-1 flex flex-wrap items-center gap-3 text-xs"
          data-testid={testId ? `${testId}-entity-links` : undefined}
        >
          {value && valueKey === "id" && (
            <Link
              className="tc-link tc-entity-ref"
              to={`${ENTITY_CONFIGS[entity].path}/${value}`}
              target="_blank"
              rel="noreferrer"
              title={`Open this ${singular.toLowerCase()} in a new tab`}
            >
              Open {singular}
            </Link>
          )}
          {!creatable.has(entity) && (
            <Link
              className="tc-link"
              to={`${ENTITY_CONFIGS[entity].path}/new`}
              target="_blank"
              rel="noreferrer"
              title={`Create a new ${singular.toLowerCase()} in a new tab`}
            >
              New {singular}
            </Link>
          )}
        </div>
      )}
      {value && valueKey === "id" && detail.isLoading && (
        <span role="status" className="text-xs">
          Loading selected {singular.toLowerCase()}…
        </span>
      )}
      {value && detail.isError && (
        <p id={`${id}-detail-error`} role="alert" className="mt-1 text-xs text-[var(--tc-neg)]">
          {singular} unavailable ({value}): {(detail.error as Error).message}{" "}
          <button type="button" className="tc-link" onClick={() => void detail.refetch()}>
            Retry selected {singular.toLowerCase()}
          </button>
        </p>
      )}
      {createOpen && (
        <div onClick={(event) => event.stopPropagation()}>
          <Modal title={`Create ${singular}`} width={500} onClose={dismissCreate}>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (draft.trim() && !create.isPending) create.mutate();
              }}
            >
              <TextInput
                autoFocus
                required
                withAsterisk={false}
                label={entity === "domains" ? "Domain" : "Name"}
                value={draft}
                disabled={create.isPending}
                onChange={(event) => setDraft(event.target.value)}
              />
              {create.isError && (
                <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
                  {(create.error as Error).message}
                </p>
              )}
              <div className="mt-5 flex justify-end gap-2">
                <button type="button" className="tc-btn" disabled={create.isPending} onClick={dismissCreate}>
                  Cancel
                </button>
                <button type="submit" className="tc-btn-primary" disabled={!draft.trim() || create.isPending}>
                  {create.isPending ? "Creating…" : "Create"}
                </button>
              </div>
            </form>
          </Modal>
        </div>
      )}
    </div>
  );
}
