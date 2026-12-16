// ApiKeysModal.tsx —— #468 行内 API key 管理：列出一个用户的活跃/已撤销 API keys，
// 支持创建（服务端仅返回一次明文）与撤销。仅 administrator 可见（列表侧已控制入口）。
// #1546：一次性明文 key 的丢失保护——未复制前关闭/遮罩/Esc/Dismiss 均二次确认；复制失败可见
// 错误并可手动选中；创建/撤销错误 role=alert、成功清旧错误；名称输入补可访问标签并忽略 IME
// 组合输入期间的 Enter（避免中文输入法选词误创建）。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useState } from "react";
import { Button } from "@mantine/core";
import { useTranslation } from "react-i18next";

import Modal from "../../components/Modal";
import ConfirmDialog from "../../components/ConfirmDialog";
import { createApiKey, fetchApiKeys, revokeApiKey, type ApiKey } from "../../lib/users";
import { formatDateTime } from "../../lib/display-format";
import { useCreatedKey, type CreatedKeyState } from "./use-created-key";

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
  // #1545：创建进行中禁止关闭（避免隐藏进行中的一次性明文结果）；未复制明的确认由 useCreatedKey 负责。
  const [creating, setCreating] = useState(false);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["users", userId, "api-keys"] });
    void qc.invalidateQueries({ queryKey: ["users"] });
  };

  return (
    <>
      <Modal
        title={`${t("users.apiKeys.title", "API keys")} — ${username}`}
        width={800}
        onClose={created.requestClose}
        closeDisabled={creating}
        footer={<ApiKeysFooter onClose={created.requestClose} disabled={creating} />}
      >
        <ApiKeysDialogContent
          userId={userId}
          error={error}
          created={created}
          keys={keys.data ?? []}
          keysLoading={keys.isLoading}
          keysError={keys.isError ? (keys.error as Error).message : null}
          onRetryKeys={() => void keys.refetch()}
          retryingKeys={keys.isFetching}
          onCreatingChange={setCreating}
          onError={setError}
          onChanged={refresh}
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

function ApiKeysFooter({ onClose, disabled }: { onClose: () => void; disabled: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="flex justify-end">
      <button type="button" className="tc-btn" onClick={onClose} disabled={disabled} data-testid="api-keys-close">
        {t("users.apiKeys.close", "Close")}
      </button>
    </div>
  );
}

function ApiKeysDialogContent({
  userId,
  error,
  created,
  keys,
  keysLoading,
  keysError,
  onRetryKeys,
  retryingKeys,
  onCreatingChange,
  onError,
  onChanged,
}: {
  userId: number;
  error: string | null;
  created: CreatedKeyState;
  keys: ApiKey[];
  keysLoading: boolean;
  keysError: string | null;
  onRetryKeys: () => void;
  retryingKeys: boolean;
  onCreatingChange: (busy: boolean) => void;
  onError: (message: string | null) => void;
  onChanged: () => void;
}) {
  return (
    <div data-testid="api-keys-modal">
      {error && (
        <p role="alert" data-testid="api-keys-error" className="mb-2 text-sm text-[var(--tc-neg)]">
          {error}
        </p>
      )}
      {created.createdRaw && <CreatedKeyPanel created={created} />}
      <CreateKeyForm
        userId={userId}
        onPendingChange={onCreatingChange}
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
        onRetry={onRetryKeys}
        retrying={retryingKeys}
        onError={onError}
        onChanged={onChanged}
      />
    </div>
  );
}

/** #468/#1546：一次性明文块（仅展示一次；复制失败可见错误并自动选中明文）。 */
function CreatedKeyPanel({ created }: { created: CreatedKeyState }) {
  const { t } = useTranslation();
  return (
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
  );
}

function CreateKeyForm({
  userId,
  onPendingChange,
  onError,
  onCreated,
}: {
  userId: number;
  onPendingChange: (busy: boolean) => void;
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
  // layout effect：busy 与 mutation pending 同帧对齐，避免关闭守卫在响应返回后残留一帧。
  useLayoutEffect(() => {
    onPendingChange(create.isPending);
  }, [create.isPending, onPendingChange]);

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
        <div className="text-xs text-[var(--tc-muted)]" title={apiKey.createdAt}>
          {apiKey.keyPrefix} · {formatDateTime(apiKey.createdAt)}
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
  onRetry,
  retrying,
  onError,
  onChanged,
}: {
  userId: number;
  keys: ApiKey[];
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  retrying: boolean;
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
        <KeyListNotice
          loading={loading}
          error={error}
          retrying={retrying}
          onRetry={onRetry}
          hasKeys={keys.length > 0}
        />
        {keys.map((key) => (
          <KeyRow key={key.id} apiKey={key} revoking={revoking === key.id} onRequestRevoke={setPendingRevoke} />
        ))}
      </ul>
      <ConfirmDialog
        open={pendingRevoke !== null}
        title={t("users.apiKeys.revokeTitle", "Revoke API key")}
        message={
          pendingRevoke
            ? t("users.apiKeys.revokeConfirm", { name: pendingRevoke.name, prefix: pendingRevoke.keyPrefix })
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

/** #1545：列表加载/空态/失败重试；失败时给出可点击 Retry（不再静默空列表）。 */
function KeyListNotice({
  loading,
  error,
  retrying,
  onRetry,
  hasKeys,
}: {
  loading: boolean;
  error: string | null;
  retrying: boolean;
  onRetry: () => void;
  hasKeys: boolean;
}) {
  const { t } = useTranslation();
  if (loading) return <li className="py-3 text-sm text-[var(--tc-muted)]">{t("users.apiKeys.loading", "Loading…")}</li>;
  if (error) {
    return (
      <li role="alert" className="py-3 text-sm text-[var(--tc-neg)]">
        <p>{error}</p>
        <Button size="xs" variant="default" mt={6} onClick={onRetry} loading={retrying} data-testid="api-keys-retry">
          {t("common.retry", { defaultValue: "Retry" })}
        </Button>
      </li>
    );
  }
  if (hasKeys) return null;
  return <li className="py-3 text-sm text-[var(--tc-muted)]">{t("users.apiKeys.none", "No API keys")}</li>;
}
