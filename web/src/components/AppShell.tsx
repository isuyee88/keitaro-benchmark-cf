import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";

import { assetSrc, useBranding } from "../lib/branding";
import { fetchHealth } from "../lib/health";
import { clearToken } from "../lib/auth";
import { listEntitiesPage, type EntityName } from "../lib/entities";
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

// 弹层按需加载：入口 chunk 已贴近 120 kB 硬门限，弹层只在点击 Maintenance/Reports 动作时打开。
const PostbackModal = lazy(() => import("./PostbackModal"));
const StatusModal = lazy(() => import("./StatusModal"));
const BlackWhiteListsModal = lazy(() => import("./BlackWhiteListsModal"));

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
      { label: "Black and White Lists", action: "blacklist" },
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
    title: "Black and White Lists",
    description:
      "Campaign lists are edited per campaign: open a Campaign and use the Lists tab. This quick dialog is kept as a pointer to that editor.",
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
      "Traffic simulation is not implemented yet (F7): the click endpoint resolves real request metadata and cannot fabricate IP/User-Agent safely from the admin UI.",
  },
  delete: {
    title: "Delete statistics",
    description:
      "Deleting statistics is a dangerous operation and is intentionally disabled (F7). No D1/AE deletion endpoint is exposed in this build.",
  },
};

function isGroupActive(group: Group, pathname: string): boolean {
  return group.children.some((c) => "to" in c && pathname.startsWith(c.to));
}

// #66：全局搜索的对象数据扩展——顶栏搜索除了 NAV 导航标签，还联想对象行
//（campaign/offer/source/domain hostname），复用既有 /api/admin/<entity>?q= 白名单搜索，
// 不新增模糊全表扫描端点。回车/点击直达对应列表页并预填 q（ObjectList 挂载时读 URL q）。
interface ObjectHit {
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

// #57/#58：主题切换——图标语义=当前解析主题（太阳=浅色组、月亮=深色组）；点击在浅/深间切换并持久化；
// 首次未选择时为 auto（跟随系统，含实时联动），一旦手动点击即固定。
// #58：设置页 Appearance 选档经 tc-theme-change 事件同步到本按钮（mode 状态随外部改动刷新）。
const MODE_LABELS: Record<ThemeMode, string> = {
  auto: "跟随系统",
  light: "浅色",
  soft: "柔和浅色",
  dark: "深色",
  "dark-hc": "高对比深色",
};

function ThemeToggle() {
  const [mode, setMode] = useState<ThemeMode>(loadThemeMode);
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolvedTheme(mode));

  useEffect(() => {
    setResolved(setThemeMode(mode));
  }, [mode]);

  useEffect(() => {
    if (mode !== "auto") return;
    return watchSystemDark(() => setResolved(applyTheme("auto")));
  }, [mode]);

  useEffect(() => {
    const sync = () => {
      const m = loadThemeMode();
      setMode(m);
      setResolved(resolvedTheme(m));
    };
    window.addEventListener(THEME_CHANGE_EVENT, sync);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, sync);
  }, []);

  const modeLabel = MODE_LABELS[mode];
  return (
    <button
      type="button"
      data-testid="theme-toggle"
      aria-label={`切换主题（当前${resolved === "light" ? "浅色" : "深色"}，${modeLabel}）`}
      title={`主题：${modeLabel}（点击切换到${resolved === "light" ? "深色" : "浅色"}）`}
      onClick={() => setMode(resolved === "light" ? "dark" : "light")}
      className="grid h-10 w-10 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10"
    >
      <Icon name={resolved === "light" ? "sun" : "moon"} width={20} height={20} />
    </button>
  );
}

export default function AppShell() {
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
          ? [{ label: node.label, run: () => navigate(node.to) }]
          : node.children.map((child) => ({
              label: child.label,
              run: () => ("to" in child ? navigate(child.to) : "action" in child ? setAction(child.action) : undefined),
            })),
      ),
    [navigate],
  );
  const results = query.trim()
    ? searchable.filter((r) => r.label.toLowerCase().includes(query.trim().toLowerCase()))
    : [];

  // #66：对象数据联想——输入防抖 250ms 后逐实体 q= 搜索（复用白名单 LIKE，每实体 limit=5）。
  // 仅登录会话请求；失败静默（联想是增强，不阻塞导航搜索）。
  const [objectHits, setObjectHits] = useState<ObjectHit[]>([]);
  const [hitsBusy, setHitsBusy] = useState(false);
  const trimmed = query.trim();
  useEffect(() => {
    if (!trimmed) {
      setObjectHits([]);
      return;
    }
    let alive = true;
    setHitsBusy(true);
    const timer = setTimeout(async () => {
      const entities = OBJECT_SEARCH_ENTITIES;
      const out = await Promise.all(
        entities.map(async (e) => {
          try {
            const page = await listEntitiesPage(e.name, { limit: 5, search: trimmed });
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
      setObjectHits(out.filter((x): x is ObjectHit => x !== null && x.rows.length > 0));
      setHitsBusy(false);
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
      setHitsBusy(false);
    };
  }, [trimmed]);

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
          aria-label="切换侧栏"
          aria-expanded={sidebarOpen}
          onClick={() => setSidebarOpen((v) => !v)}
          className="grid h-11 w-11 shrink-0 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10"
        >
          <Icon name="menu" />
        </button>
        <NavLink
          to="/"
          className="ml-3 flex shrink-0 items-center text-[22px] font-semibold tracking-tight text-[var(--tc-text-invert)]"
        >
          {branding.logo ? (
            <img
              src={assetSrc(branding.logo)}
              alt="Traffic Console"
              data-testid="brand-logo"
              className="max-h-8 max-w-[200px] object-contain"
            />
          ) : (
            "Traffic Console"
          )}
        </NavLink>

        <div ref={searchRef} className="absolute hidden w-[384px] md:block" style={{ left: "calc(50% - 176.5px)" }}>
          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              // #66：回车优先直达对象列表页并预填 q；无对象命中时退回 NAV 首条。
              const hit = objectHits[0];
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
              aria-label="全局搜索"
              placeholder="Search"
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
              aria-label="搜索结果"
              className="absolute top-9 w-full rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] py-1 text-sm text-[var(--tc-text)] shadow-lg"
            >
              {results.length === 0 && objectHits.length === 0 && (
                <p className="px-3 py-2 text-[var(--tc-muted)]">{hitsBusy ? "搜索中…" : "无匹配项"}</p>
              )}
              {results.map((r) => (
                <button
                  key={r.label}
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
              {/* #66：对象数据命中——分组渲染实体标签，行点击直达列表页并预填 q。 */}
              {objectHits.map((hit) => (
                <div key={hit.path} data-testid={`search-object-${hit.entity}`}>
                  <p className="px-3 pt-2 pb-0.5 text-xs font-medium text-[var(--tc-muted)]">
                    {OBJECT_SEARCH_ENTITIES.find((e) => e.name === hit.entity)?.label}
                  </p>
                  {hit.rows.map((row) => (
                    <button
                      key={`${hit.entity}-${row.id}`}
                      type="button"
                      role="option"
                      aria-selected={false}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => gotoObject(hit.path, row.label)}
                      className="block w-full truncate px-3 py-2 pl-6 text-left hover:bg-[var(--tc-active)]"
                    >
                      {row.label}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="ml-auto flex items-center gap-1 pr-4">
          <ThemeToggle />
          <HeaderMenu label="帮助" icon="help">
            {() => (
              <div className="px-3 py-2">
                <p className="font-medium">Traffic Console</p>
                <p className="mt-1 text-xs text-[var(--tc-muted)]">M6.1 壳层 · 快捷键与帮助将在 M6.5 接入</p>
              </div>
            )}
          </HeaderMenu>
          <HeaderMenu label="通知" icon="bell">
            {() => <p className="px-3 py-2 text-[var(--tc-muted)]">暂无通知</p>}
          </HeaderMenu>
          <HeaderMenu label="账户" icon="account">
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
                  退出登录
                </button>
              </div>
            )}
          </HeaderMenu>
        </div>
      </header>

      {sidebarOpen && (
        <button
          type="button"
          aria-label="关闭侧栏"
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 top-[44px] z-20 bg-black/30 md:hidden"
        />
      )}

      <aside
        aria-label="主导航"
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
                    <span className="truncate">{node.label}</span>
                  </NavLink>
                </li>
              ) : (
                <li key={node.label}>
                  <button
                    type="button"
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
                    <span className="flex-1 truncate">{node.label}</span>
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
                              {child.label}
                            </NavLink>
                          ) : "disabled" in child ? (
                            <span
                              aria-disabled="true"
                              className="flex h-10 cursor-not-allowed items-center pl-10 pr-2 text-sm text-[var(--tc-text-faint)]"
                            >
                              {child.label}
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setAction(child.action)}
                              className="flex h-10 w-full items-center rounded-md pl-10 pr-2 text-left text-sm text-[var(--tc-text)] hover:bg-[var(--tc-active)]"
                            >
                              {child.label}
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
      </Suspense>
      {action && action !== "postback" && action !== "status" && action !== "blacklist" && (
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
