// table-header-semantics.ts —— 可排序表头的 ARIA 语义单一真源（#1542 / F-LOG-05 / F-CROSS-10）。
//
// mantine-datatable@9.8.4 的 DataTableColumn 不消费 customAttributes，也不会给表头输出
// scope/aria-sort；这里用受支持的 tableRef + 真实 DOM 属性写入，让排序方向可被读屏与自动化判定。

export type SortDir = "asc" | "desc";
export type ColumnSort = { key: string; dir: SortDir } | null | undefined;
export type AriaSortValue = "ascending" | "descending" | "none";

export interface SortableColumn {
  key: string;
  sortable?: boolean;
}

export interface HeaderAttributeTarget {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** A rendered `<th>` (or test double) that can be mapped back to its column definition. */
export interface HeaderLookupTarget extends HeaderAttributeTarget {
  getAttribute(name: string): string | null;
  querySelector?(selector: string): { getAttribute(name: string): string | null } | null;
}

export interface HeaderTableTarget {
  querySelectorAll(selector: string): Iterable<HeaderLookupTarget>;
}

/** 可排序列：当前排序列返回 ascending/descending，其余可排序列返回 none；不可排序列返回 null（不写属性）。 */
export function ariaSortFor(column: SortableColumn, sort: ColumnSort): AriaSortValue | null {
  if (!column.sortable) return null;
  if (sort?.key === column.key) return sort.dir === "asc" ? "ascending" : "descending";
  return "none";
}

/** 写入一个表头单元格的语义：所有列 scope="col"；仅可排序列带 aria-sort（含 none）。 */
export function applyHeaderSemantics(th: HeaderAttributeTarget, column: SortableColumn, sort: ColumnSort): void {
  th.setAttribute("scope", "col");
  const ariaSort = ariaSortFor(column, sort);
  if (ariaSort) th.setAttribute("aria-sort", ariaSort);
  else th.removeAttribute("aria-sort");
}

/**
 * Resolve a rendered header's column key. MantineEntityList tags its title with `data-col-key`
 * (needed for drag/reorder), while TcDataTable/mantine-datatable puts `data-accessor` on `<th>`.
 */
export function headerColumnKey(th: HeaderLookupTarget): string | null {
  const tagged = th.querySelector?.("[data-col-key]")?.getAttribute("data-col-key");
  return tagged || th.getAttribute("data-accessor") || null;
}

/**
 * Apply table-level semantics to every `<th>` in a rendered table:
 * - every header gets `scope="col"`;
 * - mapped sortable columns get `aria-sort` (ascending/descending/none), others lose stale `aria-sort`.
 *
 * This runs against real DOM nodes via the supported `tableRef` API because mantine-datatable does
 * not consume `customAttributes` on columns.
 */
export function applyTableHeaderSemantics(
  table: HeaderTableTarget | null | undefined,
  columns: readonly SortableColumn[],
  sort: ColumnSort,
): void {
  if (!table) return;
  const columnsByKey = new Map(columns.map((column) => [column.key, column]));
  for (const th of table.querySelectorAll("thead th")) {
    const column = headerColumnKey(th);
    const definition = column ? columnsByKey.get(column) : undefined;
    if (definition) {
      applyHeaderSemantics(th, definition, sort);
    } else {
      th.setAttribute("scope", "col");
      th.removeAttribute("aria-sort");
    }
  }
}
