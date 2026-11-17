// HelpPanel.tsx —— 站内帮助弹层（#52：上下文帮助从占位链接接到真实内容）。
// 所有帮助入口（对象列表、设置头、维护页、顶部 帮助 菜单）经 useHelp 打开本弹层，
// 内容来自 lib/help.ts 的 HELP_TOPICS，落点始终在站内。
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

import { HELP_MENU, HELP_TOPICS, type HelpTopic } from "../lib/help";

import Modal from "./Modal";

interface HelpApi {
  open: (topic: HelpTopic) => void;
  close: () => void;
}

const HelpCtx = createContext<HelpApi | null>(null);

export function useHelp(): HelpApi {
  const ctx = useContext(HelpCtx);
  if (!ctx) throw new Error("useHelp must be used within <HelpProvider>");
  return ctx;
}

export function HelpProvider({ children }: { children: ReactNode }) {
  const [topic, setTopic] = useState<HelpTopic | null>(null);
  const close = useCallback(() => setTopic(null), []);
  return (
    <HelpCtx.Provider value={{ open: setTopic, close }}>
      {children}
      {topic && <HelpPanel key={topic} topic={topic} onClose={close} />}
    </HelpCtx.Provider>
  );
}

function HelpPanel({ topic, onClose }: { topic: HelpTopic; onClose: () => void }) {
  const content = HELP_TOPICS[topic];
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

/** Header 帮助菜单入口：点击打开对应站内帮助主题。 */
export function HelpMenu({ onClose }: { onClose?: () => void }) {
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
            help.open(topic);
            onClose?.();
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
