// ApiKeysModal.tsx —— #468 行内 API key 管理：列出一个用户的活跃/已撤销 API keys，
// 支持创建（服务端仅返回一次明文）与撤销。仅 administrator 可见（列表侧已控制入口）。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { createApiKey, fetchApiKeys, revokeApiKey, type ApiKey } from "../../lib/users";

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

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["users", userId, "api-keys"] });
    void qc.invalidateQueries({ queryKey: ["users"] });
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 p-6"
      role="dialog"
      aria-modal="true"
      data-testid="api-keys-modal"
      onClick={onClose}
    >
      <div
        className="mt-8 w-full max-w-2xl rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface)] p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="mb-3 text-lg font-semibold">
          {t("users.apiKeys.title", "API keys")} — {username}
        </h2>
        {error && <p className="mb-2 text-sm text-[var(--tc-neg)]">{error}</p>}
        <CreateKeyForm userId={userId} onError={setError} onCreated={refresh} />
        <KeyList
          userId={userId}
          loading={keys.isLoading}
          error={keys.isError ? (keys.error as Error).message : null}
          keys={keys.data ?? []}
          onChanged={refresh}
        />
        <div className="mt-3 flex justify-end">
          <button type="button" className="tc-btn" onClick={onClose}>
            {t("users.apiKeys.close", "Close")}
          </button>
        </div>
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
  onCreated: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [createdRaw, setCreatedRaw] = useState<string | null>(null);
  const lastRaw = useRef<string | null>(null);

  const create = useMutation({
    mutationFn: async () => {
      const out = await createApiKey(userId, name.trim());
      lastRaw.current = out.raw;
      setName("");
      onCreated();
    },
    onSuccess: () => setCreatedRaw(lastRaw.current),
    onError: (e) => onError((e as Error).message),
  });

  return (
    <div className="mb-4">
      {createdRaw && (
        <div className="mb-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 text-sm">
          <p className="text-[var(--tc-muted)]">
            {t("users.apiKeys.createdOnce", "Store this key now — shown only once:")}
          </p>
          <code className="mt-1 block break-all text-[var(--tc-link)]">{createdRaw}</code>
          <button type="button" className="tc-link mt-2" onClick={() => setCreatedRaw(null)}>
            {t("users.apiKeys.dismiss", "Dismiss")}
          </button>
        </div>
      )}
      <div className="flex gap-2">
        <input
          className="tc-input flex-1"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("users.apiKeys.namePlaceholder", "Key name")}
          data-testid="api-key-name"
          onKeyDown={(e) => {
            if (e.key === "Enter" && name.trim() && !create.isPending) create.mutate();
          }}
        />
        <button
          type="button"
          className="tc-btn tc-btn-primary"
          disabled={!name.trim() || create.isPending}
          onClick={() => create.mutate()}
          data-testid="api-key-create"
        >
          {create.isPending ? "…" : t("users.apiKeys.create", "Create")}
        </button>
      </div>
    </div>
  );
}

function KeyList({
  userId,
  keys,
  loading,
  error,
  onChanged,
}: {
  userId: number;
  keys: ApiKey[];
  loading: boolean;
  error: string | null;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [revoking, setRevoking] = useState<number | null>(null);

  const revoke = useMutation({
    mutationFn: async (keyId: number) => {
      setRevoking(keyId);
      await revokeApiKey(userId, keyId);
    },
    onSuccess: () => {
      setRevoking(null);
      onChanged();
    },
    onError: () => setRevoking(null),
  });

  return (
    <ul className="divide-y divide-[var(--tc-border)]" data-testid="api-key-list">
      {loading && <li className="py-3 text-sm text-[var(--tc-muted)]">{t("users.apiKeys.loading", "Loading…")}</li>}
      {error && <li className="py-3 text-sm text-[var(--tc-neg)]">{error}</li>}
      {keys.length === 0 && (
        <li className="py-3 text-sm text-[var(--tc-muted)]">{t("users.apiKeys.none", "No API keys")}</li>
      )}
      {keys.map((key) => (
        <li key={key.id} className="flex items-center justify-between gap-3 py-2 text-sm">
          <div className="min-w-0">
            <div className="font-medium">{key.name}</div>
            <div className="text-xs text-[var(--tc-muted)]">
              {key.keyPrefix} · {new Date(key.createdAt).toLocaleString()}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`text-xs ${key.status === "active" ? "text-[var(--tc-pos)]" : "text-[var(--tc-muted)]"}`}
              data-testid={`api-key-status-${key.id}`}
            >
              {key.status === "active" ? t("users.apiKeys.active", "active") : t("users.apiKeys.revoked", "revoked")}
            </span>
            {key.status === "active" && (
              <button
                type="button"
                className="tc-btn tc-btn-danger"
                disabled={revoking === key.id}
                onClick={() => revoke.mutate(key.id)}
                data-testid={`api-key-revoke-${key.id}`}
              >
                {revoking === key.id ? "…" : t("users.apiKeys.revoke", "Revoke")}
              </button>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
