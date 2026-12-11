// GlobalSearch.tsx —— #881 Phase 2：用 @mantine/spotlight 命令面板替换自研搜索框，
// 保留「按动作+对象检索 → 直达路由 + 预填 q」功能，并叠加 #934 自然语言意图解析：
// 输入带「报表/reports/clicks/多维度/时间/国家/排序」等信号时，直达 /reports/* 预设路由。
// a11y/键盘（ArrowUp/Down 选、Enter 触发、Escape 关闭、mod+K 唤出）由 Spotlight 内置提供。
import { useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { Spotlight, createSpotlight } from "@mantine/spotlight";
import { Icon } from "./icons";
import { parseSearchIntent, type IntentSuggestion } from "../lib/search-intent";
import { OBJECT_SEARCH_ENTITIES, useObjectSearch, type ObjectHit } from "./SearchObjectHits";

export const [searchStore, searchController] = createSpotlight();

type SearchAction = { key: string; label: string; run: () => void };
type Goto = (path: string, q?: string) => void;

function ActionList({
  navActions,
  intentActions,
  hits,
  busy,
  goto,
  emptyText,
  busyText,
  entityLabel,
}: {
  navActions: SearchAction[];
  intentActions: IntentSuggestion[];
  hits: ObjectHit[];
  busy: boolean;
  goto: Goto;
  emptyText: string;
  busyText: string;
  entityLabel: (label: string) => string;
}) {
  const itemCount = navActions.length + intentActions.length + hits.reduce((n, h) => n + h.rows.length, 0);
  if (itemCount === 0) return <Spotlight.Empty>{busy ? busyText : emptyText}</Spotlight.Empty>;
  return (
    <>
      {navActions.map((a) => (
        <Spotlight.Action key={`nav-${a.key}`} label={a.label} closeSpotlightOnTrigger onClick={() => a.run()} />
      ))}
      {intentActions.map((intent) => (
        <Spotlight.Action
          key={intent.key}
          label={intent.label}
          closeSpotlightOnTrigger
          onClick={() => goto(intent.path)}
        />
      ))}
      {hits.map((hit) => (
        <Spotlight.ActionsGroup
          key={hit.path}
          label={entityLabel(OBJECT_SEARCH_ENTITIES.find((e) => e.name === hit.entity)?.label ?? "")}
        >
          {hit.rows.map((row) => (
            <Spotlight.Action
              key={`${hit.entity}-${row.id}`}
              label={row.label}
              data-testid={`search-object-${hit.entity}`}
              closeSpotlightOnTrigger
              onClick={() => goto(hit.path, row.label)}
            />
          ))}
        </Spotlight.ActionsGroup>
      ))}
    </>
  );
}

export default function GlobalSearch({ actions, onMobileOpen }: { actions: SearchAction[]; onMobileOpen: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const trimmed = query.trim();
  const term = trimmed.toLowerCase();
  const { hits, busy } = useObjectSearch(trimmed);

  // 动作建议：按 label/key 过滤；空查询展示全部导航（命令面板语义）。
  const navActions = term
    ? actions.filter(({ key, label }) => label.toLowerCase().includes(term) || key.toLowerCase().includes(term))
    : actions;
  // 自然语言意图：仅对足够长的输入解析，避免干扰普通对象/动作检索。
  const intentActions = trimmed.length >= 3 ? parseSearchIntent(trimmed) : [];

  const goto: Goto = (path, q) => {
    searchController.close();
    navigate(q ? `${path}?q=${encodeURIComponent(q)}` : path);
  };

  const entityLabel = (label: string) => t(`shell.nav.${label}`, { defaultValue: label });

  return (
    <>
      <button
        type="button"
        aria-label={t("shell.search.open")}
        aria-haspopup="dialog"
        onClick={() => {
          onMobileOpen();
          searchController.open();
        }}
        className="grid h-10 w-10 shrink-0 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10 md:h-9 md:w-9"
      >
        <Icon name="search" width={20} height={20} />
      </button>

      <Spotlight.Root
        store={searchStore}
        query={query}
        onQueryChange={setQuery}
        shortcut="mod + K"
        closeOnActionTrigger
        clearQueryOnClose
        returnFocus
        scrollable
        maxHeight={400}
        title={t("shell.search.label")}
      >
        <Spotlight.Search
          aria-label={t("shell.search.label")}
          placeholder={t("shell.search.placeholder")}
          leftSection={<Icon name="search" width={20} height={20} />}
        />
        <Spotlight.ActionsList>
          <ActionList
            navActions={navActions}
            intentActions={intentActions}
            hits={hits}
            busy={busy}
            goto={goto}
            emptyText={t("shell.search.empty")}
            busyText={t("shell.search.busy")}
            entityLabel={entityLabel}
          />
        </Spotlight.ActionsList>
      </Spotlight.Root>
    </>
  );
}
