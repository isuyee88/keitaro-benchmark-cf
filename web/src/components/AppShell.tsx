import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { pageTitleFor } from "../lib/page-title";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { assetSrc, useBranding } from "../lib/branding";
import { fetchHealth } from "../lib/health";
import { clearToken } from "../lib/auth";
import type { ObjectHit } from "./SearchObjectHits";
import {
  applyTheme,
  loadThemeMode,
  resolvedTheme,
  setThemeMode,
  THEME_CHANGE_EVENT,
  watchSystemDark,
  type ResolvedTheme,
  type ThemeMode,
} from "../lib/theme";
import { Icon, type IconName } from "./icons";
import Modal from "./Modal";
import { HelpMenu } from "./HelpPanel";
import { LanguageSwitcher } from "./LanguageSwitcher";

// 弹层按需加载：入口 chunk 已贴近 120 kB 硬门限，弹层只在点击 Maintenance/Reports 动作时打开。
const PostbackModal = lazy(() => import("./PostbackModal"));
const StatusModal = lazy(() => import("./StatusModal"));
const BlackWhiteListsModal = lazy(() => import("./BlackWhiteListsModal"));
const SimulateTrafficModal = lazy(() => import("./SimulateTrafficModal"));

type ActionName = "blacklist" | "postback" | "status" | "simulate" | "delete";

interface Leaf {
  kind: "link";
  label: string;
  to: string;
  icon: IconName;
}

interface Group {
  kind: "group";
  label: string;
  icon: IconName;
  children: Array<
    { label: string; to: string } | { label: string; action: ActionName } | { label: string; disabled: true }
  >;
}

type TopLevel = Leaf | Group;

const NAV: TopLevel[] = [
  { kind: "link", label: "Dashboard", to: "/", icon: "dashboard" },
  { kind: "link", label: "Campaigns", to: "/campaigns", icon: "campaigns" },
  // 共享 Flow 是独立对象（可被任意多个 Campaign 引用），需要全局入口；与 Keitaro 的差异来自模型差异。
  { kind: "link", label: "Flows", to: "/flows", icon: "flows" },
  { kind: "link", label: "Landing Pages", to: "/landings", icon: "landings" },
  { kind: "link", label: "Affiliate Networks", to: "/networks", icon: "networks" },
  { kind: "link", label: "Offers", to: "/offers", icon: "offers" },
  { kind: "link", label: "Traffic Sources", to: "/sources", icon: "sources" },
  {
    kind: "group",
    label: "Reports",
    icon: "reports",
    children: [
      { label: "Create report", to: "/reports/create" },
      { label: "Clicks log", to: "/reports/clicks" },
      { label: "Conversions log", to: "/reports/conversions" },
      { label: "Exported reports", to: "/reports/exported" },
      { label: "Click filtering lists", action: "blacklist" },
    ],
  },
  { kind: "link", label: "Trends", to: "/trends", icon: "trends" },
  { kind: "link", label: "Domains", to: "/domains", icon: "domains" },
  { kind: "link", label: "Users", to: "/users", icon: "users" },
  {
    kind: "group",
    label: "Settings",
    icon: "settings",
    children: [
      { label: "Main", to: "/settings/main" },
      { label: "Bot lists", to: "/settings/bots" },
      { label: "System", to: "/settings/system" },
      { label: "Privacy", to: "/settings/privacy" },
      { label: "Branding", to: "/settings/branding" },
      { label: "Appearance", to: "/settings/appearance" },
      { label: "Postback URL", action: "postback" },
      { label: "Custom metrics", to: "/settings/custom-metrics" },
      { label: "Conversion types", to: "/settings/conversion-types" },
      { label: "Geo DBs", to: "/settings/geo-dbs" },
    ],
  },
  {
    kind: "group",
    label: "Maintenance",
    icon: "maintenance",
    children: [
      { label: "Geo profiles", to: "/maintenance/geo-profiles" },
      { label: "Status", action: "status" },
      { label: "Logs", to: "/maintenance/logs" },
      { label: "Archive", to: "/maintenance/archive" },
      { label: "Import conversions", to: "/maintenance/import" },
      { label: "Simulate traffic", action: "simulate" },
      { label: "Delete statistics", action: "delete" },
    ],
  },
  { kind: "link", label: "Integrations", to: "/integrations", icon: "integrations" },
];

const ACTION_META: Record<ActionName, { title: string; description: string }> = {
  blacklist: {
    title: "Click filtering lists",
    description:
      "Filter incoming campaign clicks by IP/CIDR, country, User-Agent or referrer. These rules are also available in the campaign Lists tab.",
  },
  postback: {
    title: "Postback URL",
    description: "",
  },
  status: {
    title: "Status",
    description: "",
  },
  simulate: {
    title: "Simulate traffic",
    description:
      "Run a test click from a chosen IP and User-Agent through the real routing decision (dry run; no statistics, uniqueness or Flow-cap side effects).",
  },
  delete: {
    title: "Delete statistics",
    description:
      "Deleting statistics is intentionally disabled: no data-deletion endpoint is exposed, so recorded traffic cannot be erased from the admin UI.",
  },
};

// `label` is the stable English source key, not the rendered text.
function titleRoutes(labelFor: (label: string) => string) {
  return NAV.flatMap((node) =>
    node.kind === "link"
      ? [{ label: labelFor(node.label), to: node.to }]
      : node.children.flatMap((child) =>
          "to" in child ? [{ label: `${labelFor(child.label)} · ${labelFor(node.label)}`, to: child.to }] : [],
        ),
  );
}

function isGroupActive(group: Group, pathname: string): boolean {
  return group.children.some((c) => "to" in c && pathname.startsWith(c.to));
}

// #66：对象数据联想（campaign/offer/source/domain 行级命中）已下沉 lazy chunk
//（#81 主包瘦身）；回车直达与占位逻辑经 onState 回传保留在此。
const SearchObjectHits = lazy(() => import("./SearchObjectHits"));

function HeaderMenu({
  label,
  icon,
  children,
}: {
  label: string;
  icon: IconName;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
        className="grid h-10 w-10 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10"
      >
        <Icon name={icon} width={24} height={24} />
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-11 z-50 min-w-56 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] py-1 text-sm text-[var(--tc-text)] shadow-lg"
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

function HealthBadge() {
  const { data, error, isLoading } = useQuery({ queryKey: ["health"], queryFn: fetchHealth });
  const label = error ? "unreachable" : isLoading ? "checking" : (data?.status ?? "unknown");
  const tone = error
    ? "bg-[var(--tc-danger)]"
    : isLoading
      ? "bg-[var(--tc-warning-text)]"
      : data?.status === "ok"
        ? "bg-[var(--tc-success-strong)]"
        : "bg-[var(--tc-warning-text)]";

  return (
    <span className="inline-flex items-center gap-2 text-xs text-[var(--tc-muted)]">
      <span className={`h-2 w-2 rounded-full ${tone}`} aria-hidden="true" />
      <span data-testid="health-status">{label}</span>
    </span>
  );
}

// 顶栏循环系统 → 浅色 → 深色 → 系统。设置页仍提供额外档位。
const MODE_LABELS: Record<ThemeMode, string> = {
  auto: "跟随系统",
  light: "浅色",
  soft: "柔和浅色",
  dark: "深色",
  "dark-hc": "高对比深色",
};

function ThemeToggle() {
  const { t } = useTranslation();
  const modeLabel = (value: ThemeMode) => t(`shell.theme.${value}`, { defaultValue: MODE_LABELS[value] });
  const [mode, setMode] = useState<ThemeMode>(loadThemeMode);
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolvedTheme(mode));

  useEffect(() => {
    if (mode !== "auto") return;
    return watchSystemDark(() => setResolved(applyTheme("auto")));
  }, [mode]);

  useEffect(() => {
    const sync = (event: Event) => {
      const next = (event as CustomEvent<ThemeMode>).detail;
      setMode(next);
      setResolved(resolvedTheme(next));
    };
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, sync);
  }, []);

  const nextMode = mode === "auto" ? "light" : resolved === "light" ? "dark" : "auto";
  return (
    <button
      type="button"
      data-testid="theme-toggle"
      aria-label={t("shell.theme.change", { resolved: modeLabel(resolved), mode: modeLabel(mode) })}
      title={t("shell.theme.next", { mode: modeLabel(mode), next: modeLabel(nextMode) })}
      onClick={() => setThemeMode(nextMode)}
      className="grid h-10 w-10 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10"
    >
      <Icon name={mode === "auto" ? "monitor" : resolved === "light" ? "sun" : "moon"} width={20} height={20} />
    </button>
  );
}

export default function AppShell() {
  const { t } = useTranslation();
  const labels = useCallback((label: string) => t(`shell.nav.${label}`, { defaultValue: label }), [t]);
  const branding = useBranding();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  // 报表金额币种来自 Settings → Main；由报表/列表页的 useDisplayCurrency() 懒加载，entry 不引入。
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 768,
  );
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [action, setAction] = useState<ActionName | null>(null);
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const searchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    document.title = pageTitleFor(pathname, titleRoutes(labels));
  }, [pathname, labels]);

  useEffect(() => {
    if (!searchOpen) return;
    const onDown = (e: MouseEvent) => {
      if (searchRef.current && !searchRef.current.contains(e.target as Node)) setSearchOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [searchOpen]);

  const searchable = useMemo(
    () =>
      NAV.flatMap((node) =>
        node.kind === "link"
          ? [{ key: node.label, label: labels(node.label), run: () => navigate(node.to) }]
          : node.children
              .filter((child) => !("disabled" in child))
              .map((child) => ({
                key: child.label,
                label: labels(child.label),
                run: () =>
                  "to" in child ? navigate(child.to) : "action" in child ? setAction(child.action) : undefined,
              })),
      ),
    [navigate, labels],
  );
  const searchTerm = query.trim().toLowerCase();
  const results = searchTerm
    ? searchable.filter(
        ({ key, label }) => label.toLowerCase().includes(searchTerm) || key.toLowerCase().includes(searchTerm),
      )
    : [];

  // #66：联想状态由 lazy 子组件回传（first 供回车直达、busy 供占位）。
  const [hitState, setHitState] = useState<{ first: ObjectHit | null; busy: boolean }>({
    first: null,
    busy: false,
  });
  const onHitState = useCallback((s: { first: ObjectHit | null; busy: boolean }) => setHitState(s), []);
  const trimmed = query.trim();

  const gotoObject = (path: string, q: string) => {
    navigate(`${path}?q=${encodeURIComponent(q)}`);
    setSearchOpen(false);
    setQuery("");
  };

  const logout = () => {
    clearToken();
    navigate("/login", { replace: true });
  };

  return (
    <div className="min-h-screen bg-[var(--tc-surface)] text-[var(--tc-text)]">
      <header className="fixed inset-x-0 top-0 z-40 flex h-[44px] items-center bg-[var(--tc-topbar)] text-[var(--tc-text-invert)]">
        <button
          type="button"
          aria-label={t("shell.sidebar.toggle")}
          aria-expanded={sidebarOpen}
          onClick={() => setSidebarOpen((v) => !v)}
          className="grid h-11 w-11 shrink-0 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10"
        >
          <Icon name="menu" />
        </button>
        <NavLink
          to="/"
          className="ml-2 flex min-w-0 items-center text-[22px] font-semibold tracking-tight text-[var(--tc-text-invert)] md:ml-3 md:shrink-0"
        >
          {branding.logo ? (
            <img
              src={assetSrc(branding.logo)}
              alt="Traffic Console"
              data-testid="brand-logo"
              className="max-h-8 max-w-full object-contain md:max-w-[200px]"
            />
          ) : (
            <span className="truncate">Traffic Console</span>
          )}
        </NavLink>

        <div ref={searchRef} className="absolute hidden w-[384px] md:block" style={{ left: "calc(50% - 176.5px)" }}>
          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              // #66：回车优先直达对象列表页并预填 q；无对象命中时退回 NAV 首条。
              const hit = hitState.first;
              if (hit) {
                gotoObject(hit.path, trimmed);
                return;
              }
              const first = results[0];
              if (!first) return;
              first.run();
              setSearchOpen(false);
              setQuery("");
            }}
          >
            <Icon
              name="search"
              width={18}
              height={18}
              className="pointer-events-none absolute left-2.5 top-2 text-[var(--tc-text-muted)]"
            />
            <input
              aria-label={t("shell.search.label")}
              placeholder={t("shell.search.placeholder")}
              value={query}
              onFocus={() => setSearchOpen(true)}
              onChange={(e) => {
                setQuery(e.target.value);
                setSearchOpen(true);
              }}
              onKeyDown={(e) => e.key === "Escape" && setSearchOpen(false)}
              className="h-8 w-full rounded-md border-0 bg-[var(--tc-topbar-input)] pl-8 pr-3 text-sm text-[var(--tc-text-invert)] placeholder:text-[var(--tc-text-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--tc-focus-ring)]"
            />
          </form>
          {searchOpen && query.trim() && (
            <div
              role="listbox"
              aria-label={t("shell.search.results")}
              className="absolute top-9 w-full rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] py-1 text-sm text-[var(--tc-text)] shadow-lg"
            >
              {results.length === 0 && !hitState.first && (
                <p className="px-3 py-2 text-[var(--tc-muted)]">
                  {hitState.busy ? t("shell.search.busy") : t("shell.search.empty")}
                </p>
              )}
              {results.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  role="option"
                  aria-selected={false}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    r.run();
                    setSearchOpen(false);
                    setQuery("");
                  }}
                  className="block w-full px-3 py-2 text-left hover:bg-[var(--tc-active)]"
                >
                  {r.label}
                </button>
              ))}
              {/* #66：对象数据命中（lazy chunk）——分组渲染实体标签，行点击直达列表页并预填 q；
                  chunk 未就绪时静默（NAV 导航结果不受影响）。 */}
              <Suspense fallback={null}>
                <SearchObjectHits query={trimmed} onState={onHitState} onNavigate={gotoObject} />
              </Suspense>
            </div>
          )}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-0.5 pr-2 md:gap-1 md:pr-4">
          <LanguageSwitcher />
          <ThemeToggle />
          <HeaderMenu label={t("shell.help")} icon="help">
            {(close) => <HelpMenu onClose={close} />}
          </HeaderMenu>
          <HeaderMenu label={t("shell.notifications")} icon="bell">
            {() => <p className="px-3 py-2 text-[var(--tc-muted)]">{t("shell.noNotifications")}</p>}
          </HeaderMenu>
          <HeaderMenu label={t("shell.account")} icon="account">
            {(close) => (
              <div className="py-1">
                <div className="px-3 py-2">
                  <p className="font-medium">admin</p>
                  <div className="mt-1">
                    <HealthBadge />
                  </div>
                </div>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    close();
                    logout();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-[var(--tc-active)]"
                >
                  <Icon name="logout" width={18} height={18} />
                  {t("shell.logout")}
                </button>
              </div>
            )}
          </HeaderMenu>
        </div>
      </header>

      {sidebarOpen && (
        <button
          type="button"
          aria-label={t("shell.sidebar.close")}
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 top-[44px] z-20 bg-black/30 md:hidden"
        />
      )}

      <aside
        aria-label={t("shell.sidebar.label")}
        data-testid="app-sidebar"
        inert={!sidebarOpen}
        className={[
          "fixed bottom-0 left-0 top-[44px] z-30 w-[240px] overflow-y-auto border-r border-[var(--tc-border)] bg-[var(--tc-surface)] px-2 py-4 transition-transform",
          sidebarOpen ? "translate-x-0" : "-translate-x-full",
        ].join(" ")}
      >
        <nav>
          <ul>
            {NAV.map((node) =>
              node.kind === "link" ? (
                <li key={node.label}>
                  <NavLink
                    to={node.to}
                    end={node.to === "/"}
                    className={({ isActive }) =>
                      [
                        "flex h-10 items-center gap-2 rounded-md px-3 text-sm",
                        isActive
                          ? "bg-[var(--tc-active)] font-medium text-[var(--tc-text)]"
                          : "text-[var(--tc-text)] hover:bg-[var(--tc-active)]",
                      ].join(" ")
                    }
                  >
                    <Icon name={node.icon} width={24} height={24} className="shrink-0" />
                    <span className="truncate">{labels(node.label)}</span>
                  </NavLink>
                </li>
              ) : (
                <li key={node.label}>
                  <button
                    type="button"
                    data-testid={`app-nav-${node.icon}`}
                    aria-expanded={Boolean(expanded[node.label])}
                    onClick={() => setExpanded((s) => ({ ...s, [node.label]: !s[node.label] }))}
                    className={[
                      "flex h-10 w-full items-center gap-2 rounded-md px-3 text-left text-sm",
                      isGroupActive(node, pathname)
                        ? "bg-[var(--tc-active)] font-medium text-[var(--tc-text)]"
                        : "text-[var(--tc-text)] hover:bg-[var(--tc-active)]",
                    ].join(" ")}
                  >
                    <Icon name={node.icon} width={24} height={24} className="shrink-0" />
                    <span className="flex-1 truncate">{labels(node.label)}</span>
                    <Icon
                      name="chevron"
                      width={16}
                      height={16}
                      className={`shrink-0 text-[var(--tc-muted)] transition-transform ${expanded[node.label] ? "rotate-90" : ""}`}
                    />
                  </button>
                  {expanded[node.label] && (
                    <ul className="py-0.5">
                      {node.children.map((child) => (
                        <li key={child.label}>
                          {"to" in child ? (
                            <NavLink
                              to={child.to}
                              className={({ isActive }) =>
                                [
                                  "flex h-10 items-center rounded-md pl-10 pr-2 text-sm",
                                  isActive
                                    ? "bg-[var(--tc-active)] font-medium text-[var(--tc-text)]"
                                    : "text-[var(--tc-text)] hover:bg-[var(--tc-active)]",
                                ].join(" ")
                              }
                            >
                              {labels(child.label)}
                            </NavLink>
                          ) : "disabled" in child ? (
                            <span
                              aria-disabled="true"
                              className="flex h-10 cursor-not-allowed items-center pl-10 pr-2 text-sm text-[var(--tc-text-faint)]"
                            >
                              {labels(child.label)}
                            </span>
                          ) : (
                            <button
                              type="button"
                              data-testid={`app-nav-action-${child.action}`}
                              onClick={() => setAction(child.action)}
                              className="flex h-10 w-full items-center rounded-md pl-10 pr-2 text-left text-sm text-[var(--tc-text)] hover:bg-[var(--tc-active)]"
                            >
                              {labels(child.label)}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ),
            )}
          </ul>
        </nav>
      </aside>

      <main
        className={[
          "min-h-screen bg-[var(--tc-surface)] px-4 pb-8 pt-[60px] transition-[margin]",
          sidebarOpen ? "md:ml-[240px]" : "md:ml-0",
        ].join(" ")}
      >
        <Outlet />
      </main>

      <Suspense fallback={null}>
        {action === "postback" && <PostbackModal onClose={() => setAction(null)} />}
        {action === "status" && <StatusModal onClose={() => setAction(null)} />}
        {action === "blacklist" && <BlackWhiteListsModal onClose={() => setAction(null)} />}
        {action === "simulate" && <SimulateTrafficModal onClose={() => setAction(null)} />}
      </Suspense>
      {action && action !== "postback" && action !== "status" && action !== "blacklist" && action !== "simulate" && (
        <Modal title={ACTION_META[action].title} onClose={() => setAction(null)}>
          <p className="text-sm text-[var(--tc-muted)]">{ACTION_META[action].description}</p>
          <div className="mt-6 flex justify-end">
            <button
              type="button"
              onClick={() => setAction(null)}
              className="h-[36.8px] rounded-md bg-[var(--tc-success)] px-4 text-sm font-medium text-[var(--tc-text-invert)] hover:brightness-95"
            >
              OK
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
