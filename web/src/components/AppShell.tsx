import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { pageTitleFor } from "../lib/page-title";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { assetSrc, useBranding } from "../lib/branding";
import { fetchHealth } from "../lib/health";
import { clearToken } from "../lib/auth";
import { fmtDateTime } from "../lib/report";
import {
  NOTIFICATION_ROUTES,
  fetchNotifications,
  readSeenAt,
  unreadCount,
  writeSeenAt,
  type NotificationKind,
} from "../lib/notifications";
import GlobalSearch from "./GlobalSearch";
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

function isGroupActive(group: Group, pathname: string): boolean {
  return group.children.some((c) => "to" in c && pathname.startsWith(c.to));
}

function HeaderMenu({
  label,
  icon,
  children,
  menu = true,
  badge,
  onOpen,
}: {
  label: string;
  icon: IconName;
  /** 是否声明菜单语义；通知等静态面板用 false（无 menuitem、不设 aria-haspopup）。 */
  menu?: boolean;
  /** 触发器内的角标（如通知未读数）；装饰性，计数在 aria-label 里表达。 */
  badge?: ReactNode;
  /** 菜单打开时回调（通知面板用于写入已读标记）。 */
  onOpen?: () => void;
  /** 第二参数为触发器 ref：帮助详情关闭后需还焦到仍挂载的顶栏按钮（菜单项会卸载）。 */
  children: (close: () => void, trigger: RefObject<HTMLButtonElement | null>) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // #611 C03：ArrowUp 打开时聚焦菜单末项（W3C APG menu-button）。
  const focusLastRef = useRef(false);

  const close = useCallback(() => setOpen(false), []);
  const openNow = useCallback(() => {
    onOpen?.();
    setOpen(true);
  }, [onOpen]);
  const toggle = useCallback(() => {
    if (open) setOpen(false);
    else openNow();
  }, [open, openNow]);
  const closeReturnFocus = useCallback(() => {
    setOpen(false);
    requestAnimationFrame(() => triggerRef.current?.focus());
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // #611 C03：打开后聚焦首项（ArrowUp 则为末项）；无 menuitem 的静态面板（通知空态）不夺焦。
  useEffect(() => {
    if (!open) return;
    const items = menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [];
    if (items.length > 0) items[focusLastRef.current ? items.length - 1 : 0].focus();
    focusLastRef.current = false;
  }, [open]);

  const menuitems = () => menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [];
  const moveFocus = (delta: number) => {
    const items = menuitems();
    if (items.length === 0) return;
    const current = document.activeElement;
    let idx = Array.prototype.indexOf.call(items, current);
    if (idx < 0) idx = delta > 0 ? -1 : items.length;
    items[(idx + delta + items.length) % items.length].focus();
  };

  const onTriggerKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      focusLastRef.current = e.key === "ArrowUp";
      openNow();
    } else if (e.key === "Escape") {
      setOpen(false);
    } else if (e.key === "Tab") {
      // 焦点将离开触发器：关闭菜单，不抢焦点（浏览器继续默认 Tab 顺序）。
      setOpen(false);
    }
  };

  const onMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      moveFocus(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      moveFocus(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      menuitems()[0]?.focus();
    } else if (e.key === "End") {
      e.preventDefault();
      const items = menuitems();
      items[items.length - 1]?.focus();
    } else if (e.key === "Escape") {
      e.preventDefault();
      closeReturnFocus();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div ref={ref} className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup={menu ? "menu" : undefined}
        onClick={toggle}
        onKeyDown={onTriggerKeyDown}
        className="relative grid h-10 w-10 place-items-center rounded text-[var(--tc-topbar-text)] hover:bg-white/10"
      >
        <Icon name={icon} width={24} height={24} />
        {badge}
      </button>
      {open && (
        <div
          ref={menuRef}
          role={menu ? "menu" : undefined}
          onKeyDown={onMenuKeyDown}
          className="absolute right-0 top-11 z-50 min-w-56 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] py-1 text-sm text-[var(--tc-text)] shadow-lg"
        >
          {children(close, triggerRef)}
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
            {data.version} · {data.environment ?? "unknown"}
          </p>
          <p className="mt-0.5 text-xs text-[var(--tc-text-muted)]" data-testid="deploy-no-metadata">
            {t("shell.identity.noMetadata", { defaultValue: "（无部署元数据）" })}
          </p>
        </div>
      )}
      <button
        type="button"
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
      </button>
    </div>
  );
}

/** #541 通知中心：真实信号列表 + 未读角标 + 来源页跳转。
 * 数据源：/api/admin/notifications（只读聚合 rollup/postback/domain 失败事实）。
 * 未读标记存 localStorage（打开面板即写入），服务端零写入（验收「不引入新的写放大」）。
 * 读取失败（含会话 401）→ 明确「不可用」空态，不中断会话、不伪造通知。
 * 有条目时按菜单语义渲染（menuitem 可键盘循环），空态保持静态 status 面板。 */
const NOTIFICATION_KIND_TITLES: Record<NotificationKind, string> = {
  rollup: "shell.notifications.kind.rollup",
  postback: "shell.notifications.kind.postback",
  domain: "shell.notifications.kind.domain",
};

function NotificationMenu() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ["notifications"],
    queryFn: fetchNotifications,
    retry: false,
    refetchOnWindowFocus: false,
    refetchInterval: 60_000,
  });
  const items = query.isSuccess ? query.data : [];
  const [seenAt, setSeenAt] = useState<string | null>(() => readSeenAt());
  const unread = unreadCount(items, seenAt);
  // 打开面板即视为已读：写入当前时刻标记，角标随后归零；列表仍展示全部条目。
  const markSeen = useCallback(() => {
    const now = new Date().toISOString();
    writeSeenAt(now);
    setSeenAt(now);
  }, []);
  const hasItems = items.length > 0;
  const label =
    unread > 0
      ? t("shell.notifications.withCount", {
          count: unread,
          defaultValue: "Notifications ({{count}} unread)",
        })
      : t("shell.notifications");

  return (
    <HeaderMenu
      label={label}
      icon="bell"
      menu={hasItems}
      onOpen={markSeen}
      badge={
        unread > 0 ? (
          <span
            aria-hidden="true"
            data-testid="notifications-badge"
            className="absolute right-0.5 top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-[var(--tc-danger)] px-0.5 text-[10px] font-semibold leading-none text-[var(--tc-text-invert)] ring-2 ring-[var(--tc-topbar)]"
          >
            {unread > 9 ? "9+" : unread}
          </span>
        ) : undefined
      }
    >
      {(close) => {
        if (query.isPending) {
          return (
            <div role="status" className="px-3 py-2 text-[var(--tc-muted)]">
              {t("shell.notifications.loading")}
            </div>
          );
        }
        if (query.isError || !hasItems) {
          return (
            <div role="status" data-testid="notifications-empty" className="px-3 py-2 text-[var(--tc-muted)]">
              {query.isError ? t("shell.notifications.unavailable") : t("shell.noNotifications")}
            </div>
          );
        }
        return (
          <div role="none" className="max-h-80 overflow-y-auto py-1">
            {items.map((item) => (
              <button
                key={item.id}
                type="button"
                role="menuitem"
                data-testid={`notification-${item.kind}`}
                onClick={() => {
                  close();
                  navigate(NOTIFICATION_ROUTES[item.kind]);
                }}
                className="flex w-full min-w-64 items-start gap-2 px-3 py-2 text-left hover:bg-[var(--tc-active)]"
              >
                <span
                  aria-hidden="true"
                  className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${
                    item.severity === "error" ? "bg-[var(--tc-danger)]" : "bg-[var(--tc-warning-text)]"
                  }`}
                />
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline justify-between gap-2">
                    <span className="truncate text-sm font-medium text-[var(--tc-text)]">
                      {t(NOTIFICATION_KIND_TITLES[item.kind])}
                    </span>
                    <span className="shrink-0 text-xs text-[var(--tc-muted)]">{fmtDateTime(item.at)}</span>
                  </span>
                  <span className="block truncate text-xs text-[var(--tc-text-muted)]">{item.detail}</span>
                </span>
              </button>
            ))}
          </div>
        );
      }}
    </HeaderMenu>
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

  useEffect(() => {
    document.title = pageTitleFor(pathname, titleRoutes(labels));
  }, [pathname, labels]);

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

        <GlobalSearch actions={searchable} onMobileOpen={() => setSidebarOpen(false)} />

        <div className="ml-auto flex shrink-0 items-center gap-0.5 pr-2 md:gap-1 md:pr-4">
          <LanguageSwitcher />
          <ThemeToggle />
          <HeaderMenu label={t("shell.help")} icon="help">
            {(close, trigger) => <HelpMenu onClose={close} triggerRef={trigger} />}
          </HeaderMenu>
          <NotificationMenu />
          <HeaderMenu label={t("shell.account")} icon="account">
            {(close) => (
              <div className="py-1">
                <div className="px-3 py-2">
                  <p className="font-medium">admin</p>
                  <div className="mt-1">
                    <HealthBadge />
                  </div>
                  <DeployIdentity />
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
              className="h-[36.8px] rounded-md bg-[var(--tc-success)] px-4 text-sm font-medium text-[var(--tc-on-success)] hover:brightness-95"
            >
              OK
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
