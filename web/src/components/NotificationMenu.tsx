import { useCallback, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { HeaderMenu } from "./HeaderMenu";
import { fmtDateTime } from "../lib/report";
import {
  NOTIFICATION_ROUTES,
  fetchNotifications,
  readSeenAt,
  unreadCount,
  writeSeenAt,
  type NotificationKind,
} from "../lib/notifications";

/** #541 通知中心：真实信号列表 + 未读角标 + 来源页跳转。
 * 数据源：/api/admin/notifications（只读聚合 rollup/postback/domain 失败事实）。
 * 未读标记存 localStorage（打开面板即写入），服务端零写入（验收「不引入新的写放大」）。
 * 读取失败（含会话 401）→ 明确「不可用」空态，不中断会话、不伪造通知。
 * 有条目时按菜单语义渲染（menuitem 可键盘循环），空态保持静态 status 面板。
 * 本组件 lazy 加载：通知库与面板 JSX 不进首屏主包（F05 包体预算）。 */
const NOTIFICATION_KIND_TITLES: Record<NotificationKind, string> = {
  rollup: "shell.notifications.kind.rollup",
  postback: "shell.notifications.kind.postback",
  domain: "shell.notifications.kind.domain",
};

export default function NotificationMenu() {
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
