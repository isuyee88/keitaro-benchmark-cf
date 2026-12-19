// use-created-key.ts —— #468/#1546 一次性明文 API key 的关闭保护状态机（从 ApiKeysModal 拆出，#1545）。
// 未复制（!hasCopied）前拦截关闭/丢弃并二次确认；复制失败可见错误并保留明文供手动复制。
import { useState } from "react";
import { useTranslation } from "react-i18next";

/** 未复制 key 时的离开意图：关闭整个弹层 or 丢弃明文块（都需确认）。 */
type LeaveIntent = "close" | "dismiss" | null;

export interface CreatedKeyState {
  createdRaw: string | null;
  hasCopied: boolean;
  copyError: string | null;
  pendingLeave: LeaveIntent;
  copyRaw: () => Promise<void>;
  requestClose: () => void;
  requestDismiss: () => void;
  onCreated: (raw: string) => void;
  cancelLeave: () => void;
  confirmLeave: () => void;
}

/** #1546：一次性明文 key 的状态机——未复制（!hasCopied）前拦截关闭/丢弃并二次确认。 */
export function useCreatedKey(onClose: () => void): CreatedKeyState {
  const { t } = useTranslation();
  const [createdRaw, setCreatedRaw] = useState<string | null>(null);
  const [hasCopied, setHasCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [pendingLeave, setPendingLeave] = useState<LeaveIntent>(null);
  const keyAtRisk = createdRaw !== null && !hasCopied;

  const clearKey = () => {
    setCreatedRaw(null);
    setHasCopied(false);
    setCopyError(null);
  };

  const copyRaw = async () => {
    if (!createdRaw) return;
    setCopyError(null);
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== "function")
        throw new Error(t("users.apiKeys.clipboardUnavailable", "Clipboard access is unavailable in this browser."));
      await navigator.clipboard.writeText(createdRaw);
      setHasCopied(true);
    } catch (failure) {
      setCopyError(
        failure instanceof Error && failure.message ? failure.message : t("users.apiKeys.copyFailed", "Copy failed."),
      );
      // 剪贴板失败时自动选中明文，用户可 Ctrl/Cmd+C 手动复制（不静默丢 key）。
      const element =
        typeof document !== "undefined" ? document.querySelector<HTMLElement>('[data-testid="api-key-raw"]') : null;
      const selection = typeof window !== "undefined" ? window.getSelection?.() : null;
      if (element && selection && typeof document.createRange === "function") {
        const range = document.createRange();
        range.selectNodeContents(element);
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
  };

  const requestClose = () => {
    if (keyAtRisk) {
      setPendingLeave("close");
      return;
    }
    clearKey();
    onClose();
  };

  const requestDismiss = () => {
    if (keyAtRisk) {
      setPendingLeave("dismiss");
      return;
    }
    clearKey();
  };

  const onCreated = (raw: string) => {
    setCreatedRaw(raw);
    setHasCopied(false);
    setCopyError(null);
  };

  const confirmLeave = () => {
    const intent = pendingLeave;
    setPendingLeave(null);
    if (intent === "close") onClose();
    clearKey();
  };

  return {
    createdRaw,
    hasCopied,
    copyError,
    pendingLeave,
    copyRaw,
    requestClose,
    requestDismiss,
    onCreated,
    cancelLeave: () => setPendingLeave(null),
    confirmLeave,
  };
}
