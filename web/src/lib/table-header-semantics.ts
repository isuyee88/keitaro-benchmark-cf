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
