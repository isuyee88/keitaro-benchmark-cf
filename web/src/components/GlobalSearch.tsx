/**
 * @module web/src/components/GlobalSearch
 * #881 Phase 2：基于 @mantine/spotlight 的全局命令面板搜索组件。
 * 支持导航动作检索、对象直达路由与 #934 自然语言报表意图解析。
 */
import { useState } from "react";
import { useNavigate } from "react-router";
import { useTranslation } from "react-i18next";
import { ActionIcon, Tooltip } from "@mantine/core";
import { Spotlight, createSpotlight } from "@mantine/spotlight";
import { Icon } from "./icons";
import { parseSearchIntent, type IntentSuggestion } from "../lib/search-intent";
import { OBJECT_SEARCH_ENTITIES, useObjectSearch, type ObjectHit } from "./SearchObjectHits";

/** 全局 Spotlight 搜索面板的 store 与控制器实例。 */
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

/** 顶栏全局搜索触发按钮与 Spotlight 命令面板。 */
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

  const shortcutHint =
    typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform ?? "") ? "⌘K" : "Ctrl+K";

  return (
    <>
      <Tooltip withinPortal label={`${t("shell.search.open")} (${shortcutHint})`} withArrow>
        <ActionIcon
          type="button"
          variant="subtle"
          size="lg"
          aria-label={t("shell.search.open")}
          aria-keyshortcuts="Control+k Meta+k"
          aria-haspopup="dialog"
          onClick={() => {
            onMobileOpen();
            searchController.open();
          }}
          style={{ color: "var(--tc-topbar-text)" }}
          className="h-10 w-10 shrink-0 rounded text-[var(--tc-topbar-text)] hover:bg-white/10 md:h-9 md:w-9"
        >
          <Icon name="search" width={20} height={20} />
        </ActionIcon>
      </Tooltip>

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
