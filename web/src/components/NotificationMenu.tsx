/**
 * @module web/src/components/NotificationMenu
 * 顶栏通知下拉菜单，展示未读计数、分类跳转与单条静音。
 */
import { useCallback, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ActionIcon, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { HeaderMenu } from "./HeaderMenu";
import { fmtDateTime } from "../lib/report";
import {
  NOTIFICATION_ROUTES,
  fetchNotifications,
  readMutedIds,
  readSeenAt,
  unreadCount,
  writeMutedIds,
  writeSeenAt,
  type NotificationKind,
} from "../lib/notifications";

const NOTIFICATION_KIND_TITLES: Record<NotificationKind, string> = {
  rollup: "shell.notifications.kind.rollup",
  postback: "shell.notifications.kind.postback",
  domain: "shell.notifications.kind.domain",
  alarm: "shell.notifications.kind.alarm",
};

/** 顶栏通知菜单按钮与弹出列表。 */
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
  const rawItems = query.isSuccess ? query.data : [];
  const [mutedIds, setMutedIds] = useState<Set<string>>(() => readMutedIds());
  const items = rawItems.filter((item) => !mutedIds.has(item.id));
  const listRef = useRef<HTMLDivElement>(null);
  const [seenAt, setSeenAt] = useState<string | null>(() => readSeenAt());
  const unread = unreadCount(items, seenAt);
  // 打开面板即视为已读：写入当前时刻标记，角标随后归零；列表仍展示全部条目。
  const markSeen = useCallback(() => {
    const now = new Date().toISOString();
    writeSeenAt(now);
    setSeenAt(now);
  }, []);
  const muteItem = useCallback((id: string) => {
    setMutedIds((prev) => {
      const next = new Set(prev);
      next.add(id);
      writeMutedIds(next);
      return next;
    });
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
      menuClassName="w-[min(300px,calc(100vw-48px))]"
      onOpen={markSeen}
      badge={
        unread > 0 ? (
          <span
            aria-hidden="true"
            data-testid="notifications-badge"
            className="absolute right-0.5 top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-[var(--tc-danger-filled)] px-1 text-xs font-semibold leading-none text-[var(--tc-on-danger)] ring-2 ring-[var(--tc-topbar)]"
          >
            {unread > 9 ? "9+" : unread}
          </span>
        ) : undefined
      }
    >
      {(close, trigger) => {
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
          <div ref={listRef} role="none" data-testid="notifications-list" className="max-h-80 overflow-y-auto py-1">
            {items.map((item, index) => (
              <div key={item.id} className="flex items-start gap-1 px-2 py-1 hover:bg-[var(--tc-active)]">
                <UnstyledButton
                  type="button"
                  role="menuitem"
                  data-testid={`notification-${item.kind}`}
                  onClick={() => {
                    close();
                    navigate(NOTIFICATION_ROUTES[item.kind]);
                  }}
                  className="flex min-w-0 flex-1 items-start gap-2 px-1 py-1 text-left"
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
                        {t(NOTIFICATION_KIND_TITLES[item.kind], { defaultValue: item.kind })}
                      </span>
                      <span className="shrink-0 text-xs text-[var(--tc-muted)]">{fmtDateTime(item.at)}</span>
                    </span>
                    <span className="block truncate text-xs text-[var(--tc-text-muted)]">{item.detail}</span>
                  </span>
                </UnstyledButton>
                <ActionIcon
                  type="button"
                  role="menuitem"
                  variant="subtle"
                  color="gray"
                  size="xs"
                  aria-label={t("shell.notifications.mute", {
                    id: item.id,
                    defaultValue: `Mute ${item.id}`,
                  })}
                  title="Mute"
                  data-testid={`notification-mute-${item.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    muteItem(item.id);
                    // 静音后该菜单项会卸载：把焦点交给相邻条目；全部静音后回到触发器，避免焦点丢失。
                    requestAnimationFrame(() => {
                      const nodes = listRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [];
                      if (nodes.length > 0) nodes[Math.min(index * 2, nodes.length - 1)]?.focus();
                      else trigger.current?.focus();
                    });
                  }}
                  className="mt-1 shrink-0"
                >
                  ×
                </ActionIcon>
              </div>
            ))}
          </div>
        );
      }}
    </HeaderMenu>
  );
}
