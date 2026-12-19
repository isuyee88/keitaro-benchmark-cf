/**
 * @module web/src/components/HelpPanel
 * In-app contextual help modal, context provider, and topbar help menu items.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";

import { HELP_MENU, HELP_TOPICS, type HelpTopic } from "../lib/help";

import TcDetailDrawer from "./TcDetailDrawer";

/** #474：帮助主题 → 既有导航标签键（复用 shell.nav / ui 键，避免重复文案）。
 * 正文段落仍由 lib/help.ts 提供（不在本包写集），本包只收口菜单标签与弹层标题。 */
const HELP_TOPIC_LABEL_KEYS: Record<HelpTopic, string> = {
  campaigns: "shell.nav.Campaigns",
  offers: "shell.nav.Offers",
  landings: "shell.nav.Landing Pages",
  flows: "shell.nav.Flows",
  sources: "shell.nav.Traffic Sources",
  networks: "shell.nav.Affiliate Networks",
  domains: "shell.nav.Domains",
  groups: "ui.Groups",
  settings: "shell.nav.Settings",
  botlists: "shell.nav.Bot lists",
  system: "shell.nav.System",
  privacy: "shell.nav.Privacy",
  branding: "shell.nav.Branding",
  appearance: "shell.nav.Appearance",
  "custom-metrics": "shell.nav.Custom metrics",
  "conversion-types": "shell.nav.Conversion types",
  "geo-dbs": "shell.nav.Geo DBs",
  "geo-profiles": "shell.nav.Geo profiles",
  archive: "shell.nav.Archive",
  logs: "shell.nav.Logs",
  import: "shell.nav.Import conversions",
};

interface HelpApi {
  /** 打开帮助主题；returnFocus 为关闭后应还焦的元素（缺省取调用时的 activeElement）。 */
  open: (topic: HelpTopic, returnFocus?: HTMLElement | null) => void;
  close: () => void;
}

const HelpCtx = createContext<HelpApi | null>(null);

/**
 * Returns the in-app help modal controller from {@link HelpProvider}.
 */
export function useHelp(): HelpApi {
  const ctx = useContext(HelpCtx);
  if (!ctx) throw new Error("useHelp must be used within <HelpProvider>");
  return ctx;
}

/**
 * Context provider that mounts the active {@link HelpPanel} modal on demand.
 */
export function HelpProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ topic: HelpTopic; returnFocus: HTMLElement | null } | null>(null);
  const close = useCallback(() => setState(null), []);
  const open = useCallback((topic: HelpTopic, returnFocus?: HTMLElement | null) => {
    // 顶栏帮助菜单项在打开详情时会被卸载：调用方显式传入仍挂载的触发器；
    // 其余入口（列表/设置帮助按钮）缺省记录调用时焦点元素，与 dialog-layer 行为一致。
    const fallback = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setState({ topic, returnFocus: returnFocus ?? fallback });
  }, []);
  return (
    <HelpCtx.Provider value={{ open, close }}>
      {children}
      {state && <HelpPanel key={state.topic} topic={state.topic} returnFocus={state.returnFocus} onClose={close} />}
    </HelpCtx.Provider>
  );
}

function HelpPanel({
  topic,
  returnFocus,
  onClose,
}: {
  topic: HelpTopic;
  returnFocus: HTMLElement | null;
  onClose: () => void;
}) {
  const content = HELP_TOPICS[topic];
  const { t } = useTranslation();
  const title = t(HELP_TOPIC_LABEL_KEYS[topic], { defaultValue: content.title });
  // #611：弹层卸载（Esc 或关闭按钮）后把焦点还给仍挂载的帮助触发器；
  // 若调用方 opener 已卸载/不可连接则退回 dialog-layer 的默认行为（不抢焦点）。
  useEffect(() => {
    return () => {
      if (returnFocus?.isConnected) requestAnimationFrame(() => returnFocus.focus());
    };
  }, [returnFocus]);
  return (
    <TcDetailDrawer opened onClose={onClose} title={`${t("shell.help")} · ${title}`} size="md">
      <div data-testid="help-panel-body" className="space-y-3 pr-1 text-sm text-[var(--tc-text)]">
        {content.paragraphs.map((paragraph, index) => (
          <p key={paragraph}>{t(`help.${topic}.p${index + 1}`, { defaultValue: paragraph })}</p>
        ))}
      </div>
    </TcDetailDrawer>
  );
}

/** Header 帮助菜单入口：点击打开对应站内帮助主题。
 *  triggerRef 指向顶栏帮助按钮：详情关闭后回到它（菜单项本身会随菜单卸载）。 */
export function HelpMenu({
  onClose,
  triggerRef,
}: {
  onClose?: () => void;
  triggerRef?: { current: HTMLButtonElement | null };
}) {
  const help = useHelp();
  const { t } = useTranslation();
  return (
    <div className="py-1">
      {HELP_MENU.map(({ topic, label }) => (
        <UnstyledButton
          key={topic}
          type="button"
          role="menuitem"
          className="flex w-full items-center px-3 py-2 text-left text-sm text-[var(--tc-text)] hover:bg-[var(--tc-active)]"
          onClick={() => {
            help.open(topic, triggerRef?.current ?? null);
            onClose?.();
          }}
        >
          {t(HELP_TOPIC_LABEL_KEYS[topic], { defaultValue: label })}
        </UnstyledButton>
      ))}
    </div>
  );
}
