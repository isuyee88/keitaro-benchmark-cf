// HelpPanel.tsx —— 站内帮助弹层（#52：上下文帮助从占位链接接到真实内容）。
// 所有帮助入口（对象列表、设置头、维护页、顶部 帮助 菜单）经 useHelp 打开本弹层，
// 内容来自 lib/help.ts 的 HELP_TOPICS，落点始终在站内。
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

import { HELP_MENU, HELP_TOPICS, type HelpTopic } from "../lib/help";

import Modal from "./Modal";

interface HelpApi {
  /** 打开帮助主题；returnFocus 为关闭后应还焦的元素（缺省取调用时的 activeElement）。 */
  open: (topic: HelpTopic, returnFocus?: HTMLElement | null) => void;
  close: () => void;
}

const HelpCtx = createContext<HelpApi | null>(null);

export function useHelp(): HelpApi {
  const ctx = useContext(HelpCtx);
  if (!ctx) throw new Error("useHelp must be used within <HelpProvider>");
  return ctx;
}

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
  // #611：弹层卸载（Esc 或关闭按钮）后把焦点还给仍挂载的帮助触发器；
  // 若调用方 opener 已卸载/不可连接则退回 dialog-layer 的默认行为（不抢焦点）。
  useEffect(() => {
    return () => {
      if (returnFocus?.isConnected) requestAnimationFrame(() => returnFocus.focus());
    };
  }, [returnFocus]);
  return (
    <Modal title={`Help · ${content.title}`} onClose={onClose}>
      <div className="space-y-3 text-sm text-[var(--tc-text)]">
        {content.paragraphs.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
      </div>
    </Modal>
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
  return (
    <div className="py-1">
      {HELP_MENU.map(({ topic, label }) => (
        <button
          key={topic}
          type="button"
          role="menuitem"
          className="flex w-full items-center px-3 py-2 text-left text-sm text-[var(--tc-text)] hover:bg-[var(--tc-active)]"
          onClick={() => {
            help.open(topic, triggerRef?.current ?? null);
            onClose?.();
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
