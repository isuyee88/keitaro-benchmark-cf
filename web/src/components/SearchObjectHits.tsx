// SearchObjectHits.tsx —— #66 对象数据联想；#81 主包瘦身时自 AppShell 下沉为 lazy chunk。
// 输入防抖 250ms 后逐实体 q= 搜索（复用 /api/admin/<entity> 白名单 LIKE，每实体 limit=5）；
// 仅登录会话请求；失败静默（联想是增强，不阻塞导航搜索）。
// onState 把首命中与 busy 回传 AppShell（回车直达 + 占位文案）；onNavigate 直达列表页并预填 q。
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { listEntitiesPage, type EntityName } from "../lib/entities";

export interface ObjectHit {
  entity: EntityName;
  path: string;
  rows: Array<{ id: string; label: string }>;
}

const OBJECT_SEARCH_ENTITIES: Array<{ name: EntityName; path: string; label: string }> = [
  { name: "campaigns", path: "/campaigns", label: "Campaigns" },
  { name: "offers", path: "/offers", label: "Offers" },
  { name: "sources", path: "/sources", label: "Traffic Sources" },
  { name: "domains", path: "/domains", label: "Domains" },
];

export default function SearchObjectHits({
  query,
  onState,
  onNavigate,
  optionIdBase,
  activeId,
}: {
  query: string;
  onState: (s: { first: ObjectHit | null; busy: boolean; hits: ObjectHit[] }) => void;
  onNavigate: (path: string, q: string) => void;
  /** #611 C09：宿主传给活动项标识（aria-activedescendant）的 id 前缀。 */
  optionIdBase?: string;
  /** #611 C09：当前活动选项 id（父组件归属的 combobox 活动项），用于 aria-selected 与高亮。 */
  activeId?: string;
}) {
  const { t } = useTranslation();
  const [objectHits, setObjectHits] = useState<ObjectHit[]>([]);

  // #84：query 变化发起防抖搜索——同步清空命中属 setState 同步调用，豁免：
  // 命中列表由 setTimeout 回调（外部系统时序）填充，清空+busy 标记须在 effect 体内先行。
  useEffect(() => {
    if (!query) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setObjectHits([]);
      onState({ first: null, busy: false, hits: [] });
      return;
    }
    let alive = true;
    onState({ first: null, busy: true, hits: [] });
    const timer = setTimeout(async () => {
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
      setObjectHits(hits);
      onState({ first: hits[0] ?? null, busy: false, hits });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
      onState({ first: null, busy: false, hits: [] });
    };
  }, [query, onState]);

  if (objectHits.length === 0) return null;
  return (
    <>
      {objectHits.map((hit) => (
        <div key={hit.path} data-testid={`search-object-${hit.entity}`}>
          <p className="px-3 pt-2 pb-0.5 text-xs font-medium text-[var(--tc-muted)]">
            {t(`shell.nav.${OBJECT_SEARCH_ENTITIES.find((e) => e.name === hit.entity)?.label}`)}
          </p>
          {hit.rows.map((row) => {
            const id = optionIdBase ? `${optionIdBase}-o-${hit.entity}-${row.id}` : undefined;
            return (
              <button
                key={`${hit.entity}-${row.id}`}
                id={id}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={activeId === id}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onNavigate(hit.path, row.label)}
                className={`block w-full truncate px-3 py-2 pl-6 text-left ${
                  activeId === id ? "bg-[var(--tc-active)]" : "hover:bg-[var(--tc-active)]"
                }`}
              >
                {row.label}
              </button>
            );
          })}
        </div>
      ))}
    </>
  );
}
