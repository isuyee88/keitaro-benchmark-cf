/**
 * @module web/src/components/AppShell
 * 应用主框架：顶部导航栏、侧边栏导航树、主题切换、全局搜索与 Maintenance 弹层入口。
 */
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { UnstyledButton } from "@mantine/core";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { pageTitleFor } from "../lib/page-title";
import { groupListId, isGroupActive, isLinkActive } from "../lib/app-nav-active";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { assetSrc, useBranding } from "../lib/branding";
import { fetchHealth } from "../lib/health";
import { clearToken } from "../lib/auth";
import { clearDashboardSessionCache } from "../lib/dashboard-cache";
import { clearSessionExpiry } from "../lib/session-expiry";
import { HeaderMenu } from "./HeaderMenu";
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
import { LanguageSwitcher } from "./LanguageSwitcher";
import { createPrefetchHandlers, prefetchRouteData, preloadRouteChunk } from "../lib/prefetch";

// 全局搜索、帮助菜单、内联 fallback Modal 从首屏 entry 下沉：仅在用户实际需要时加载，腾出入口包体预算。
const GlobalSearch = lazy(() => import("./GlobalSearch"));
const HelpMenu = lazy(() => import("./HelpPanel").then((m) => ({ default: m.HelpMenu })));

// 弹层按需加载：入口 chunk 已贴近 120 kB 硬门限，弹层只在点击 Maintenance/Reports 动作时打开。
const PostbackModal = lazy(() => import("./PostbackModal"));
const StatusModal = lazy(() => import("./StatusModal"));
const BlackWhiteListsModal = lazy(() => import("./BlackWhiteListsModal"));
const SimulateTrafficModal = lazy(() => import("./SimulateTrafficModal"));
const NotificationMenu = lazy(() => import("./NotificationMenu"));

type ActionName = "blacklist" | "postback" | "status" | "simulate";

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
    | { label: string; to: string }
    | { label: string; action: ActionName }
    | { label: string; disabled: true; descriptionKey: string }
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
      { label: "Placements & Stop-Loss", to: "/placements" },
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
      { label: "Postback URL", to: "/settings/postback" },
      { label: "Custom metrics", to: "/settings/custom-metrics" },
      { label: "Conversion types", to: "/settings/conversion-types" },
      { label: "Geo DBs", to: "/settings/geo-dbs" },
      { label: "RUM / CWV", to: "/settings/monitoring" },
    ],
  },
  {
    kind: "group",
    label: "Maintenance",
    icon: "maintenance",
    children: [
      { label: "Geo profiles", to: "/maintenance/geo-profiles" },
      { label: "Status", to: "/maintenance/status" },
      { label: "Logs", to: "/maintenance/logs" },
      { label: "Archive", to: "/maintenance/archive" },
      { label: "Import conversions", to: "/maintenance/import" },
      { label: "Simulate traffic", action: "simulate" },
      // F-SHELL-03：删除统计没有后端删除端点，保留「有意禁用」入口 + 说明，不再用只含 OK 的死胡同弹层。
      { label: "Delete statistics", disabled: true, descriptionKey: "shell.action.delete.description" },
    ],
  },
  { kind: "link", label: "Integrations", to: "/integrations", icon: "integrations" },
];

// `label` is the stable English source key, not the rendered text.
function titleRoutes(labelFor: (label: string) => string) {
  const fromNav = NAV.flatMap((node) =>
    node.kind === "link"
      ? [{ label: labelFor(node.label), to: node.to }]
      : node.children.flatMap((child) =>
          "to" in child ? [{ label: `${labelFor(child.label)} · ${labelFor(node.label)}`, to: child.to }] : [],
        ),
  );
  // E 当前入口：/reports/trends 与顶层 Trends 同页；补精确映射（pageTitleFor 最长前缀），
  // 避免落到 Reports 容器或错父级标题；/trends 的既有映射保留。
  return [...fromNav, { label: `${labelFor("Trends")} · ${labelFor("Reports")}`, to: "/reports/trends" }];
}

function HealthBadge() {
  const { t } = useTranslation();
  const { data, error, isLoading } = useQuery({ queryKey: ["health"], queryFn: fetchHealth });
  const label = error ? "unreachable" : isLoading ? "checking" : (data?.status ?? "unknown");
  const display = t(`shell.health.${label}`, { defaultValue: label });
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
      <span data-testid="health-status">{display}</span>
    </span>
  );
}

/** #541 D09：账户菜单内的部署身份对账。
 * 复用 HealthBadge 的同一 useQuery(["health"])（React Query 同 key 去重，不新增第二次请求）；
 * 三态：有云元数据（显示真实 id/tag/timestamp 并可复制）/ 无元数据（明示，不伪造 tag）/
 * 健康读取失败（显示版本不可用，不伪造版本）。
 * 复制项恒渲染为账户菜单首项 menuitem（无元数据时 aria-disabled 仍可聚焦、点击 no-op），
 * 稳定首项/占位顺序：health 未到/失败时首项不是退出项，ArrowDown/Enter 不会直接登出；
 * health 结果异步到达时不抢用户当前焦点。 */
function DeployIdentity() {
  const { t } = useTranslation();
  const { data, error, isLoading } = useQuery({ queryKey: ["health"], queryFn: fetchHealth });
  const cf = data?.cloudflareVersion;
  const copyLabel = t("shell.identity.copy", { defaultValue: "复制部署标识" });
  const copy = () => {
    if (!cf) return;
    const pending = navigator.clipboard?.writeText(`tag: ${cf.tag}\ntimestamp: ${cf.timestamp}`);
    pending?.catch(() => {
      // 剪贴板不可用时静默：菜单行为不受影响，不伪称复制成功。
    });
  };

  return (
    <div className="mt-1">
      {isLoading ? null : error || !data ? (
        <p data-testid="deploy-identity-unavailable" className="text-xs text-[var(--tc-text-muted)]">
          {t("shell.identity.unavailable", { defaultValue: "版本不可用" })}
        </p>
      ) : cf ? (
        <div data-testid="deploy-identity">
          <p className="flex items-center gap-1.5 text-xs text-[var(--tc-text)]">
            <span className="text-[var(--tc-text-muted)]">{t("shell.identity.deploy", { defaultValue: "部署" })}</span>
            <code data-testid="deploy-tag" className="break-all">
              {cf.tag}
            </code>
          </p>
          <p className="mt-0.5 text-xs text-[var(--tc-text-muted)]" data-testid="deploy-timestamp">
            {cf.timestamp}
          </p>
        </div>
      ) : (
        <div data-testid="deploy-identity-fallback">
          <p className="text-xs text-[var(--tc-text)]" data-testid="deploy-product-version">
            {data.version} · {data.environment ?? t("common.unknown", { defaultValue: "unknown" })}
          </p>
          <p className="mt-0.5 text-xs text-[var(--tc-text-muted)]" data-testid="deploy-no-metadata">
            {t("shell.identity.noMetadata", { defaultValue: "（无部署元数据）" })}
          </p>
        </div>
      )}
      <UnstyledButton
        role="menuitem"
        aria-label={copyLabel}
        aria-disabled={!cf}
        onClick={copy}
        data-testid="deploy-copy"
        className={`mt-1 rounded border border-[var(--tc-border)] px-1.5 py-0.5 text-xs ${
          cf ? "text-[var(--tc-text-muted)] hover:bg-[var(--tc-active)]" : "cursor-default opacity-50"
        }`}
      >
        {copyLabel}
      </UnstyledButton>
    </div>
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
    <UnstyledButton
      data-testid="theme-toggle"
      aria-label={t("shell.theme.change", { resolved: modeLabel(resolved), mode: modeLabel(mode) })}
      title={t("shell.theme.next", { mode: modeLabel(mode), next: modeLabel(nextMode) })}
      onClick={() => setThemeMode(nextMode)}
      className="grid h-11 w-11 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10"
    >
      <Icon name={mode === "auto" ? "monitor" : resolved === "light" ? "sun" : "moon"} width={20} height={20} />
    </UnstyledButton>
  );
}

function findActiveGroupLabel(pathname: string): string | null {
  for (const node of NAV) {
    if (node.kind === "group" && isGroupActive(node, pathname)) return node.label;
  }
  return null;
}

/** 应用全局外壳布局组件。 */
export default function AppShell() {
  const { t } = useTranslation();
  const labels = useCallback((label: string) => t(`shell.nav.${label}`, { defaultValue: label }), [t]);
  const branding = useBranding();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [isDesktop, setIsDesktop] = useState(() => (typeof window === "undefined" ? true : window.innerWidth >= 768));
  // 报表金额币种来自 Settings → Main；由报表/列表页的 useDisplayCurrency() 懒加载，entry 不引入。
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window === "undefined" ? true : window.innerWidth >= 768,
  );
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarToggleRef = useRef<HTMLButtonElement>(null);
  // 桌面侧栏是常驻导航，不吃移动端焦点陷阱/滚动锁；只有窄屏打开时才进入模态闭环。
  const mobileOpen = !isDesktop && sidebarOpen;
  const [openGroup, setOpenGroup] = useState<string | null>(() => findActiveGroupLabel(pathname));
  const [prevPathname, setPrevPathname] = useState(pathname);
  if (prevPathname !== pathname) {
    setPrevPathname(pathname);
    const activeGroup = findActiveGroupLabel(pathname);
    if (activeGroup && openGroup !== activeGroup) {
      setOpenGroup(activeGroup);
    }
  }
  const [action, setAction] = useState<ActionName | null>(null);

  // 浏览器前进/后退（popstate）时关闭移动侧栏；其余导航由链接/顶栏点击与路由变化联动关闭。
  useEffect(() => {
    if (!mobileOpen) return;
    const onPopState = () => setSidebarOpen(false);
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [mobileOpen]);

  useEffect(() => {
    document.title = pageTitleFor(pathname, titleRoutes(labels));
  }, [pathname, labels]);

  const closeMobileSidebar = () => {
    if (typeof window !== "undefined" && window.innerWidth < 768) {
      setSidebarOpen(false);
    }
  };

  // 移动侧栏模态闭环（F-SHELL-01 / F-CROSS-12）：焦点入栏、Tab 循环、Esc 关闭还焦、body 滚动锁。
  useEffect(() => {
    if (!mobileOpen) return;
    const aside = sidebarRef.current;
    const body = document.body;
    const previousOverflow = body.style.overflow;
    const previousPaddingRight = body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    // 锁住底层页面滚动；保留滚动条宽度避免布局跳动。
    body.style.overflow = "hidden";
    if (scrollbarWidth > 0) body.style.paddingRight = `${scrollbarWidth}px`;

    const focusables = () => {
      const root = sidebarRef.current;
      if (!root) return [] as HTMLElement[];
      return Array.from(
        root.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])',
        ),
      ).filter((el) => el.tabIndex >= 0);
    };
    const focusFirst = () => {
      const first = focusables()[0];
      if (first) first.focus();
      else aside?.focus();
    };
    // 打开后焦点移入侧栏首个可交互项（含禁用但仍可聚焦的说明项）。
    focusFirst();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setSidebarOpen(false);
        sidebarToggleRef.current?.focus();
        return;
      }
      if (event.key !== "Tab") return;
      const root = sidebarRef.current;
      if (!root) return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        root.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (!(active instanceof Node) || !root.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && active === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      body.style.overflow = previousOverflow;
      body.style.paddingRight = previousPaddingRight;
    };
  }, [mobileOpen]);

  const closeMobileOverlay = () => {
    setSidebarOpen(false);
    sidebarToggleRef.current?.focus();
  };

  // 点击侧栏以外的顶栏导航/通知/账户等控件时先收侧栏（避免导航后侧栏仍遮住新页面）；
  // 侧栏内点击、切换按钮与遮罩各自处理，不在此重复关闭。
  const handleShellClickCapture = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!mobileOpen) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest("#app-sidebar")) return;
    if (target.closest('button[aria-controls="app-sidebar"]')) return;
    if (target.closest('[data-testid="sidebar-overlay"]')) return;
    setSidebarOpen(false);
  };

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(min-width: 48em)");
    const onChange = (e: MediaQueryListEvent) => {
      setIsDesktop(e.matches);
      setSidebarOpen(e.matches);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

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
  const logout = () => {
    clearDashboardSessionCache();
    clearToken();
    clearSessionExpiry();
    navigate("/login", { replace: true });
  };

  return (
    <div
      className="min-h-screen overflow-x-clip bg-[var(--tc-surface)] text-[var(--tc-text)]"
      onClickCapture={handleShellClickCapture}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[60] focus:rounded-md focus:bg-[var(--tc-surface)] focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-[var(--tc-text)] focus:shadow-lg"
      >
        {t("shell.skip.title", { defaultValue: "Skip to main content" })}
      </a>
      <header className="tc-topbar fixed inset-x-0 top-0 z-40 flex h-[44px] items-center bg-[var(--tc-topbar)] text-[var(--tc-text-invert)]">
        <UnstyledButton
          ref={sidebarToggleRef}
          aria-label={t("shell.sidebar.toggle")}
          aria-expanded={sidebarOpen}
          aria-controls="app-sidebar"
          onClick={() => setSidebarOpen((v) => !v)}
          className="grid h-11 w-11 shrink-0 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10"
        >
          <Icon name="menu" />
        </UnstyledButton>
        <NavLink
          to="/"
          className="ml-1.5 flex min-w-0 items-center text-[17px] font-semibold tracking-tight text-[var(--tc-text-invert)] md:ml-3 md:shrink-0 md:text-[22px]"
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

        <Suspense fallback={null}>
          <GlobalSearch actions={searchable} onMobileOpen={() => setSidebarOpen(false)} />
        </Suspense>

        <div className="ml-auto flex shrink-0 items-center gap-0.5 pr-2 md:gap-1 md:pr-4">
          <LanguageSwitcher />
          <ThemeToggle />
          <HeaderMenu label={t("shell.help")} icon="help">
            {(close, trigger) => (
              <Suspense fallback={null}>
                <HelpMenu onClose={close} triggerRef={trigger} />
              </Suspense>
            )}
          </HeaderMenu>
          <Suspense fallback={null}>
            <NotificationMenu />
          </Suspense>
          <HeaderMenu label={t("shell.account")} icon="account">
            {(close) => (
              <div className="py-1">
                <div className="px-3 py-2">
                  <p className="font-medium">{t("shell.account.user", { defaultValue: "admin" })}</p>
                  <div className="mt-1">
                    <HealthBadge />
                  </div>
                  <DeployIdentity />
                </div>
                <UnstyledButton
                  role="menuitem"
                  onClick={() => {
                    close();
                    logout();
                  }}
                  className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-[var(--tc-active)]"
                >
                  <Icon name="logout" width={18} height={18} />
                  {t("shell.logout")}
                </UnstyledButton>
              </div>
            )}
          </HeaderMenu>
        </div>
      </header>

      {mobileOpen && (
        <div
          aria-hidden="true"
          data-testid="sidebar-overlay"
          onClick={closeMobileOverlay}
          className="fixed inset-0 top-[44px] z-20 bg-black/30 md:hidden"
        />
      )}

      <aside
        id="app-sidebar"
        ref={sidebarRef}
        tabIndex={-1}
        role={mobileOpen ? "dialog" : undefined}
        aria-modal={mobileOpen ? true : undefined}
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
                  {(() => {
                    // 顶层链接用段边界 + Trends 旧深链（/reports/trends）归一到 Trends 入口；
                    // NavLink 的前缀匹配无法表达该别名，因此这里手算 active 与 aria-current。
                    const active = isLinkActive(node, pathname);
                    return (
                      <Link
                        to={node.to}
                        onClick={closeMobileSidebar}
                        aria-current={active ? "page" : undefined}
                        data-active={active ? "true" : undefined}
                        {...createPrefetchHandlers(
                          () => prefetchRouteData(node.to),
                          () => preloadRouteChunk(node.to),
                        )}
                        className={[
                          "flex h-11 items-center gap-2 rounded-md px-3 text-sm md:h-10 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tc-focus-ring)]",
                          active
                            ? "bg-[var(--tc-active)] font-medium text-[var(--tc-text)]"
                            : "text-[var(--tc-text)] hover:bg-[var(--tc-active)]",
                        ].join(" ")}
                      >
                        <Icon name={node.icon} width={24} height={24} className="shrink-0" />
                        <span className="truncate">{labels(node.label)}</span>
                      </Link>
                    );
                  })()}
                </li>
              ) : (
                <li key={node.label}>
                  <UnstyledButton
                    data-testid={`app-nav-${node.icon}`}
                    aria-expanded={openGroup === node.label}
                    aria-controls={groupListId(node.icon)}
                    onClick={() => setOpenGroup((cur) => (cur === node.label ? null : node.label))}
                    className={[
                      "flex h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm md:h-10 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tc-focus-ring)]",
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
                      className={`shrink-0 text-[var(--tc-muted)] transition-transform ${openGroup === node.label ? "rotate-90" : ""}`}
                    />
                  </UnstyledButton>
                  {openGroup === node.label && (
                    <ul id={groupListId(node.icon)} className="py-0.5">
                      {node.children.map((child) => (
                        <li key={child.label}>
                          {"to" in child ? (
                            <NavLink
                              to={child.to}
                              onClick={closeMobileSidebar}
                              {...createPrefetchHandlers(
                                () => prefetchRouteData(child.to),
                                () => preloadRouteChunk(child.to),
                              )}
                              className={({ isActive }) =>
                                [
                                  "flex h-11 items-center rounded-md pl-10 pr-2 text-sm md:h-10 transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tc-focus-ring)]",
                                  isActive
                                    ? "bg-[var(--tc-active)] font-medium text-[var(--tc-text)]"
                                    : "text-[var(--tc-text)] hover:bg-[var(--tc-active)]",
                                ].join(" ")
                              }
                            >
                              {labels(child.label)}
                            </NavLink>
                          ) : "disabled" in child ? (
                            <span className="flex h-10 items-center">
                              <span
                                tabIndex={0}
                                aria-disabled="true"
                                aria-describedby={`app-nav-disabled-${child.label.replace(/\s+/g, "-").toLowerCase()}`}
                                title={t(child.descriptionKey)}
                                data-testid={`app-nav-item-${child.label.replace(/\s+/g, "-").toLowerCase()}`}
                                className="flex h-11 w-full cursor-not-allowed items-center rounded-md pl-10 pr-2 text-sm text-[var(--tc-text-faint)] md:h-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tc-focus-ring)]"
                              >
                                {labels(child.label)}
                              </span>
                              <span
                                id={`app-nav-disabled-${child.label.replace(/\s+/g, "-").toLowerCase()}`}
                                className="sr-only"
                              >
                                {t(child.descriptionKey)}
                              </span>
                            </span>
                          ) : (
                            <UnstyledButton
                              data-testid={`app-nav-action-${child.action}`}
                              onClick={() => {
                                setAction(child.action);
                                if (typeof window !== "undefined" && window.innerWidth < 768) {
                                  setSidebarOpen(false);
                                }
                              }}
                              className="flex min-h-[44px] w-full items-center rounded-md pl-10 pr-2 text-left text-sm text-[var(--tc-text)] hover:bg-[var(--tc-active)] md:min-h-[40px]"
                            >
                              {labels(child.label)}
                            </UnstyledButton>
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
        id="main-content"
        tabIndex={-1}
        inert={mobileOpen}
        className={[
          "min-h-screen min-w-0 bg-[var(--tc-bg)] px-4 pb-8 pt-[60px] transition-[margin] focus:outline-none",
          sidebarOpen ? "md:ml-[240px]" : "md:ml-0",
        ].join(" ")}
      >
        <Suspense
          fallback={
            <div className="grid min-h-[40vh] place-items-center text-sm text-[var(--tc-muted)]">
              {t("common.loading", { defaultValue: "Loading…" })}
            </div>
          }
        >
          <Outlet />
        </Suspense>
      </main>

      <Suspense fallback={null}>
        {action === "postback" && <PostbackModal onClose={() => setAction(null)} />}
        {action === "status" && <StatusModal onClose={() => setAction(null)} />}
        {action === "blacklist" && <BlackWhiteListsModal onClose={() => setAction(null)} />}
        {action === "simulate" && <SimulateTrafficModal onClose={() => setAction(null)} />}
      </Suspense>
    </div>
  );
}
