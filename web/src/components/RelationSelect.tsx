import { useContext, useEffect, useId, useRef, useState } from "react";
import { Combobox, ScrollArea, useCombobox } from "@mantine/core";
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
import { DialogDepth, closeIntent, popupZIndex, useEscapeLayer } from "../lib/dialog-layer";
import { refreshEntityCache, writeEntityDetail } from "../lib/entity-cache";
import { canSelectEntityReference } from "../lib/entity-reference";
import { queryKeys } from "../lib/query-keys";
import { sessionIdentity } from "../lib/use-me";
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
  const depth = useContext(DialogDepth);
  const createFormId = `${id}-create-form`.replace(/[^a-zA-Z0-9_-]/g, "");
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const restoringFocus = useRef(false);
  const hadCreateOpen = useRef(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [active, setActive] = useState(-1);
  const [createOpen, setCreateOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const singular = ENTITY_CONFIGS[entity].singular;
  const identity = entity === "offers" ? sessionIdentity() : undefined;
  useEffect(() => {
    if (createOpen) {
      hadCreateOpen.current = true;
    } else if (hadCreateOpen.current) {
      hadCreateOpen.current = false;
      restoringFocus.current = true;
      input.current?.focus();
    }
  }, [createOpen]);

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(query.trim()), 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  const pages = useInfiniteQuery({
    queryKey: queryKeys.entities.relationList(entity, {
      search,
      campaignId,
      state,
      ...(identity ? { identity } : {}),
    }),
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => {
      if (entity === "offers" && identity !== sessionIdentity()) throw new Error("offers read permission required");
      return listEntitiesPage(entity, {
        search,
        campaignId,
        state,
        limit: PAGE_SIZE,
        offset: pageParam,
        sort: "id",
        order: "asc",
        signal,
      });
    },
    getNextPageParam: (last, _pages, offset) => {
      const next = offset + last.rows.length;
      return last.rows.length > 0 && next < last.total && next <= 100_000 ? next : undefined;
    },
    enabled: open && !disabled,
    retry: false,
    staleTime: 30_000,
  });
  const detail = useQuery({
    queryKey: queryKeys.entities.detail(entity, value, identity),
    queryFn: ({ signal }) => {
      if (entity === "offers" && identity !== sessionIdentity()) throw new Error("offers read permission required");
      return getEntity(entity, value, signal);
    },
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
  const items = [
    ...(query.trim() ? [] : [{ value: "", label: emptyLabel, id: "__clear" }]),
    ...(!query.trim() && canPin && !rows.some((row) => String(row[valueKey]) === value)
      ? [{ value, label: selectedLabel, id: `__selected-${value}` }]
      : []),
    ...rows.map((row) => ({ value: String(row[valueKey] ?? ""), label: rowLabel(entity, row), id: String(row.id) })),
  ];
  const searching = query.trim() !== search;
  useEffect(() => {
    if (open && !searching && active >= 0)
      document.getElementById(`${id}-option-${active}`)?.scrollIntoView({ block: "nearest" });
  }, [id, open, searching, active, items.length]);

  const close = () => {
    setOpen(false);
    setQuery("");
    setSearch("");
    setActive(-1);
  };
  const choose = (next: string) => {
    onChange(next);
    close();
  };
  const dropdownOpen = open && !disabled;
  const combobox = useCombobox({
    opened: dropdownOpen,
    onDropdownClose: () => close(),
  });
  // #1148：下拉是当前最上层可交互浮层，展开期间注册到 dialog 栈；Escape 由本层消费（收起下拉、还原选中值）。
  // 否则整页/子弹窗在 window capture 级抢走 Escape 并直接关闭编辑器（见 lib/dialog-layer.ts）。
  useEscapeLayer(close, dropdownOpen);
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
      writeEntityDetail(client, entity, row);
      choose(String(row[valueKey] ?? ""));
      setCreateOpen(false);
      setDraft("");
    },
  });
  const dismissCreate = () => {
    if (closeIntent(create.isPending) !== "close") return;
    setCreateOpen(false);
    create.reset();
  };

  return (
    <div ref={root} className="relative min-w-0 flex-1">
      <Combobox
        store={combobox}
        zIndex={popupZIndex(depth)}
        withinPortal
        keepMounted={false}
        onOptionSubmit={(val) => choose(val === "__clear__" ? "" : val)}
      >
        <Combobox.Target>
          <input
            ref={input}
            aria-label={label}
            role="combobox"
            aria-expanded={open}
            aria-controls={`${id}-options`}
            aria-activedescendant={open && active >= 0 && items[active] ? `${id}-option-${active}` : undefined}
            aria-autocomplete="list"
            aria-describedby={detail.isError ? `${id}-detail-error` : undefined}
            className="tc-input w-full"
            autoComplete="off"
            data-testid={testId}
            disabled={disabled}
            placeholder={`Search ${ENTITY_CONFIGS[entity].title.toLowerCase()}…`}
            value={open ? query : selectedLabel}
            onFocus={() => {
              if (restoringFocus.current) {
                restoringFocus.current = false;
                return;
              }
              setOpen(true);
              setQuery("");
              setActive(-1);
            }}
            onClick={() => setOpen(true)}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(-1);
              setOpen(true);
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setOpen(true);
                setActive((index) =>
                  Math.max(0, Math.min(items.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))),
                );
              } else if (event.key === "Enter" && open) {
                event.preventDefault();
                if (!searching && !pages.isFetching && items[active]) choose(items[active].value);
              } else if (event.key === "Tab") close();
              // Escape 不在这里处理：下拉展开时由 useEscapeLayer 作为栈顶消费（含 preventDefault +
              // stopImmediatePropagation），避免下层 dialog 抢走事件；收起后 Escape 继续归下层（离开编辑器）。
            }}
          />
        </Combobox.Target>
        <Combobox.Dropdown p={0}>
          <ScrollArea.Autosize mah={256} type="scroll">
            <Combobox.Options id={`${id}-options`} aria-label={`${label} options`}>
              {(searching || pages.isLoading) && (
                <p role="status" className="px-3 py-2 text-sm">
                  Loading {ENTITY_CONFIGS[entity].title.toLowerCase()}…
                </p>
              )}
              {!searching &&
                items.map((item, index) => (
                  <Combobox.Option
                    key={item.id}
                    id={`${id}-option-${index}`}
                    value={item.value || "__clear__"}
                    active={item.value === value}
                    selected={active === index}
                    // WAI-ARIA 1.2 单选 listbox：选中态只能由 aria-selected 表达。
                    // Mantine Combobox.Option 只输出 data-combobox-active / data-combobox-selected，
                    // 从不输出 aria-selected（#874 迁移丢失的旧实现语义），因此这里显式补齐；
                    // 键盘光标（selected/active）继续用 data 标记，不参与 aria-selected。
                    aria-selected={item.value === value}
                    onMouseMove={() => setActive(index)}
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
                close();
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
          <Modal
            title={`Create ${singular}`}
            width={500}
            onClose={dismissCreate}
            closeDisabled={create.isPending}
            footer={
              <div className="flex justify-end gap-2">
                <button type="button" className="tc-btn" disabled={create.isPending} onClick={dismissCreate}>
                  Cancel
                </button>
                <button
                  type="submit"
                  form={createFormId}
                  className="tc-btn-primary"
                  disabled={!draft.trim() || create.isPending}
                >
                  {create.isPending ? "Creating…" : "Create"}
                </button>
              </div>
            }
          >
            <form
              id={createFormId}
              onSubmit={(event) => {
                event.preventDefault();
                event.stopPropagation();
                if (draft.trim() && !create.isPending) create.mutate();
              }}
            >
              <label className="block space-y-2 text-sm">
                <span>{entity === "domains" ? "Domain" : "Name"}</span>
                <input
                  autoFocus
                  required
                  aria-label={entity === "domains" ? "Domain" : "Name"}
                  className="tc-input w-full"
                  value={draft}
                  disabled={create.isPending}
                  onChange={(event) => setDraft(event.target.value)}
                />
              </label>
              {create.isError && (
                <p role="alert" className="mt-3 text-sm text-[var(--tc-neg)]">
                  {(create.error as Error).message}
                </p>
              )}
            </form>
          </Modal>
        </div>
      )}
    </div>
  );
}
