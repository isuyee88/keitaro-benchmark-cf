/**
 * @module web/src/components/SearchObjectHits
 * #66 对象数据联想（#881 迁移到 @mantine/spotlight）：提供防抖检索 hook，
 * 由 GlobalSearch 把命中渲染成 Spotlight.Action（复用 /api/admin/<entity> 白名单 LIKE，每实体 limit=5）。
 */
import { useEffect, useState } from "react";
import { listEntitiesPage, type EntityName } from "../lib/entities";

/** 单个实体类型的对象检索命中分组。 */
export interface ObjectHit {
  entity: EntityName;
  path: string;
  rows: Array<{ id: string; label: string }>;
}

/** 支持全局对象联想检索的实体列表与路由前缀。 */
export const OBJECT_SEARCH_ENTITIES: Array<{ name: EntityName; path: string; label: string }> = [
  { name: "campaigns", path: "/campaigns", label: "Campaigns" },
  { name: "offers", path: "/offers", label: "Offers" },
  { name: "sources", path: "/sources", label: "Traffic Sources" },
  { name: "domains", path: "/domains", label: "Domains" },
];

/** 输入防抖 250ms 后逐实体检索，返回命中与忙碌状态。 */
export function useObjectSearch(query: string): { hits: ObjectHit[]; busy: boolean } {
  const [state, setState] = useState<{ hits: ObjectHit[]; busy: boolean }>({ hits: [], busy: false });

  useEffect(() => {
    if (!query.trim()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- clear stale search hits immediately when query becomes empty
      setState({ hits: [], busy: false });
      return;
    }
    let alive = true;
    setState({ hits: [], busy: true });
    const timer = window.setTimeout(async () => {
      const out = await Promise.all(
        OBJECT_SEARCH_ENTITIES.map(async (e) => {
          try {
            const page = await listEntitiesPage(e.name, { limit: 5, search: query });
            return {
              entity: e.name,
              path: e.path,
              rows: page.rows.map((r) => ({
                id: String(r.id),
                label: String(r.name ?? r.hostname ?? r.id),
              })),
            } satisfies ObjectHit;
          } catch {
            return null;
          }
        }),
      );
      if (!alive) return;
      const hits = out.filter((x): x is ObjectHit => x !== null && x.rows.length > 0);
      setState({ hits, busy: false });
    }, 250);
    return () => {
      alive = false;
      window.clearTimeout(timer);
      setState({ hits: [], busy: false });
    };
  }, [query]);

  return state;
}
