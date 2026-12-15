// ApiKeysModal.tsx —— #468 行内 API key 管理：列出一个用户的活跃/已撤销 API keys，
// 支持创建（服务端仅返回一次明文）与撤销。仅 administrator 可见（列表侧已控制入口）。
// #1546：一次性明文 key 的丢失保护——未复制前关闭/遮罩/Esc/Dismiss 均二次确认；复制失败可见
// 错误并可手动选中；创建/撤销错误 role=alert、成功清旧错误；名称输入补可访问标签并忽略 IME
// 组合输入期间的 Enter（避免中文输入法选词误创建）。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import Modal from "../../components/Modal";
import ConfirmDialog from "../../components/ConfirmDialog";
import { createApiKey, fetchApiKeys, revokeApiKey, type ApiKey } from "../../lib/users";

/** 未复制 key 时的离开意图：关闭整个弹层 or 丢弃明文块（都需确认）。 */
type LeaveIntent = "close" | "dismiss" | null;

interface CreatedKeyState {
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
function useCreatedKey(onClose: () => void): CreatedKeyState {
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

export default function ApiKeysModal({
  userId,
  username,
  onClose,
}: {
  userId: number;
  username: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ["users", userId, "api-keys"], queryFn: () => fetchApiKeys(userId), retry: false });
  const [error, setError] = useState<string | null>(null);
  const created = useCreatedKey(onClose);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["users", userId, "api-keys"] });
    void qc.invalidateQueries({ queryKey: ["users"] });
  };

  return (
    <>
      <Modal title={`${t("users.apiKeys.title", "API keys")} — ${username}`} width={800} onClose={created.requestClose}>
        <ApiKeysDialogContent
          userId={userId}
          error={error}
          created={created}
          keys={keys.data ?? []}
          keysLoading={keys.isLoading}
          keysError={keys.isError ? (keys.error as Error).message : null}
          onError={setError}
          onChanged={refresh}
          onClose={created.requestClose}
        />
      </Modal>
      <ConfirmDialog
        open={created.pendingLeave !== null}
        title={t("users.apiKeys.unretrievedTitle", "API key not copied")}
        message={
          created.pendingLeave === "dismiss"
            ? t(
                "users.apiKeys.unretrievedDismiss",
                "This API key was never copied. It is shown only once and cannot be recovered after discarding. Discard it?",
              )
            : t(
                "users.apiKeys.unretrievedClose",
                "This API key was never copied. It is shown only once and cannot be recovered after closing. Close without copying?",
              )
        }
        confirmLabel={
          created.pendingLeave === "dismiss"
            ? t("users.apiKeys.discardKey", "Discard key")
            : t("users.apiKeys.closeWithoutCopy", "Close without copying")
        }
        cancelLabel={t("users.apiKeys.keepKey", "Keep it open")}
        tone="danger"
        onCancel={created.cancelLeave}
        onConfirm={created.confirmLeave}
      />
    </>
  );
}

function ApiKeysDialogContent({
  userId,
  error,
  created,
  keys,
  keysLoading,
  keysError,
  onError,
  onChanged,
  onClose,
}: {
  userId: number;
  error: string | null;
  created: CreatedKeyState;
  keys: ApiKey[];
  keysLoading: boolean;
  keysError: string | null;
  onError: (message: string | null) => void;
  onChanged: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div data-testid="api-keys-modal">
      {error && (
        <p role="alert" data-testid="api-keys-error" className="mb-2 text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      {created.createdRaw && (
        <div className="mb-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 text-sm">
          <p className="text-[var(--tc-muted)]">
            {t("users.apiKeys.createdOnce", "Store this key now — shown only once:")}
          </p>
          <code data-testid="api-key-raw" className="mt-1 block select-all break-all text-[var(--tc-link)]">
            {created.createdRaw}
          </code>
          <div className="mt-2 flex items-center gap-3">
            <button type="button" className="tc-btn" onClick={created.copyRaw} data-testid="api-key-copy">
              {created.hasCopied ? t("users.apiKeys.copied", "Copied") : t("users.apiKeys.copy", "Copy")}
            </button>
            <button type="button" className="tc-link" onClick={created.requestDismiss} data-testid="api-key-dismiss">
              {t("users.apiKeys.dismiss", "Dismiss")}
            </button>
          </div>
          {created.copyError && (
            <p role="alert" data-testid="api-key-copy-error" className="mt-2 text-xs text-[var(--tc-neg)]">
              {created.copyError}{" "}
              {t("users.apiKeys.copyManual", "The key above is selected — press Ctrl/Cmd+C to copy it manually.")}
            </p>
          )}
        </div>
      )}
      <CreateKeyForm
        userId={userId}
        onError={onError}
        onCreated={(raw) => {
          created.onCreated(raw);
          onError(null);
          // 创建后刷新列表（原有能力：新 key 立即出现在列表中）。
          onChanged();
        }}
      />
      <KeyList
        userId={userId}
        loading={keysLoading}
        error={keysError}
        keys={keys}
        onError={onError}
        onChanged={onChanged}
      />
      <div className="mt-3 flex justify-end">
        <button type="button" className="tc-btn" onClick={onClose} data-testid="api-keys-close">
          {t("users.apiKeys.close", "Close")}
        </button>
      </div>
    </div>
  );
}

function CreateKeyForm({
  userId,
  onError,
  onCreated,
}: {
  userId: number;
  onError: (message: string | null) => void;
  onCreated: (raw: string) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");

  const create = useMutation({
    mutationFn: () => createApiKey(userId, name.trim()),
    onSuccess: (out) => {
      // #1546：成功创建必须清掉上一次的错误，错误与成功状态互斥。
      setName("");
      onError(null);
      onCreated(out.raw);
    },
    onError: (e) => onError((e as Error).message),
  });

  const submit = () => {
    if (name.trim() && !create.isPending) create.mutate();
  };

  return (
    <div className="mb-4">
      <div className="flex gap-2">
        <input
          id="api-key-name"
          aria-label={t("users.apiKeys.nameLabel", "Key name")}
          className="tc-input flex-1"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("users.apiKeys.namePlaceholder", "Key name")}
          autoComplete="off"
          data-testid="api-key-name"
          onKeyDown={(e) => {
            // IME 组合输入（中文/日文等）期间 Enter 只确认候选词，不触发创建。
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") submit();
          }}
        />
        <button
          type="button"
          className="tc-btn tc-btn-primary"
          disabled={!name.trim() || create.isPending}
          onClick={submit}
          data-testid="api-key-create"
        >
          {create.isPending ? "…" : t("users.apiKeys.create", "Create")}
        </button>
      </div>
    </div>
  );
}

function KeyRow({
  apiKey,
  revoking,
  onRequestRevoke,
}: {
  apiKey: ApiKey;
  revoking: boolean;
  onRequestRevoke: (key: ApiKey) => void;
}) {
  const { t } = useTranslation();
  const active = apiKey.status === "active";
  return (
    <li className="flex items-center justify-between gap-3 py-2 text-sm">
      <div className="min-w-0">
        <div className="font-medium">{apiKey.name}</div>
        <div className="text-xs text-[var(--tc-muted)]">
          {apiKey.keyPrefix} · {new Date(apiKey.createdAt).toLocaleString()}
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span
          className={`text-xs ${active ? "text-[var(--tc-pos)]" : "text-[var(--tc-muted)]"}`}
          data-testid={`api-key-status-${apiKey.id}`}
        >
          {active ? t("users.apiKeys.active", "active") : t("users.apiKeys.revoked", "revoked")}
        </span>
        {active && (
          <button
            type="button"
            className="tc-btn tc-btn-danger"
            disabled={revoking}
            onClick={() => onRequestRevoke(apiKey)}
            data-testid={`api-key-revoke-${apiKey.id}`}
          >
            {revoking ? "…" : t("users.apiKeys.revoke", "Revoke")}
          </button>
        )}
      </div>
    </li>
  );
}

function KeyList({
  userId,
  keys,
  loading,
  error,
  onError,
  onChanged,
}: {
  userId: number;
  keys: ApiKey[];
  loading: boolean;
  error: string | null;
  onError: (message: string | null) => void;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [revoking, setRevoking] = useState<number | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<ApiKey | null>(null);

  const revoke = useMutation({
    mutationFn: async (keyId: number) => {
      setRevoking(keyId);
      onError(null);
      await revokeApiKey(userId, keyId);
    },
    onSuccess: () => {
      setRevoking(null);
      setPendingRevoke(null);
      onError(null);
      onChanged();
    },
    onError: (e) => {
      setRevoking(null);
      setPendingRevoke(null);
      onError((e as Error).message);
    },
  });

  return (
    <>
      <ul className="divide-y divide-[var(--tc-border)]" data-testid="api-key-list">
        {loading && <li className="py-3 text-sm text-[var(--tc-muted)]">{t("users.apiKeys.loading", "Loading…")}</li>}
        {error && (
          <li role="alert" className="py-3 text-sm text-[var(--tc-neg)]">
            {error}
          </li>
        )}
        {!loading && !error && keys.length === 0 && (
          <li className="py-3 text-sm text-[var(--tc-muted)]">{t("users.apiKeys.none", "No API keys")}</li>
        )}
        {keys.map((key) => (
          <KeyRow key={key.id} apiKey={key} revoking={revoking === key.id} onRequestRevoke={setPendingRevoke} />
        ))}
      </ul>
      <ConfirmDialog
        open={pendingRevoke !== null}
        title={t("users.apiKeys.revokeTitle", "Revoke API key")}
        message={
          pendingRevoke
            ? t(
                "users.apiKeys.revokeConfirm",
                `Revoke API key "${pendingRevoke.name}" (${pendingRevoke.keyPrefix})? Integrations using this key will immediately stop working.`,
              )
            : ""
        }
        confirmLabel={t("users.apiKeys.revoke", "Revoke")}
        tone="danger"
        busy={revoking !== null}
        onCancel={() => setPendingRevoke(null)}
        onConfirm={() => {
          if (pendingRevoke) revoke.mutate(pendingRevoke.id);
        }}
      />
    </>
  );
}
