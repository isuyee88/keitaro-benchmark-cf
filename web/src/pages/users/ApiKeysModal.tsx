// ApiKeysModal.tsx —— #468 行内 API key 管理：列出一个用户的活跃/已撤销 API keys，
// 支持创建（服务端仅返回一次明文）与撤销。仅 administrator 可见（列表侧已控制入口）。
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import Modal from "../../components/Modal";
import ConfirmDialog from "../../components/ConfirmDialog";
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
    <Modal title={`${t("users.apiKeys.title", "API keys")} — ${username}`} width={800} onClose={onClose}>
      <div data-testid="api-keys-modal">
        {error && <p className="mb-2 text-sm text-[var(--tc-neg)]">{error}</p>}
        <CreateKeyForm userId={userId} onError={setError} onCreated={refresh} />
        <KeyList
          userId={userId}
          loading={keys.isLoading}
          error={keys.isError ? (keys.error as Error).message : null}
          keys={keys.data ?? []}
          onError={setError}
          onChanged={refresh}
        />
        <div className="mt-3 flex justify-end">
          <button type="button" className="tc-btn" onClick={onClose}>
            {t("users.apiKeys.close", "Close")}
          </button>
        </div>
      </div>
    </Modal>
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
  const [copied, setCopied] = useState(false);
  const lastRaw = useRef<string | null>(null);

  const create = useMutation({
    mutationFn: async () => {
      const out = await createApiKey(userId, name.trim());
      lastRaw.current = out.raw;
      setName("");
      setCopied(false);
      onCreated();
    },
    onSuccess: () => setCreatedRaw(lastRaw.current),
    onError: (e) => onError((e as Error).message),
  });

  const copyRaw = () => {
    if (!createdRaw) return;
    void navigator.clipboard?.writeText(createdRaw).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };

  return (
    <div className="mb-4">
      {createdRaw && (
        <div className="mb-3 rounded-md border border-[var(--tc-border)] bg-[var(--tc-surface-muted)] p-3 text-sm">
          <p className="text-[var(--tc-muted)]">
            {t("users.apiKeys.createdOnce", "Store this key now — shown only once:")}
          </p>
          <code className="mt-1 block break-all text-[var(--tc-link)]">{createdRaw}</code>
          <div className="mt-2 flex items-center gap-3">
            <button type="button" className="tc-btn" onClick={copyRaw}>
              {copied ? t("users.apiKeys.copied", "Copied") : t("users.apiKeys.copy", "Copy")}
            </button>
            <button type="button" className="tc-link" onClick={() => setCreatedRaw(null)}>
              {t("users.apiKeys.dismiss", "Dismiss")}
            </button>
          </div>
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
          className={`text-xs ${apiKey.status === "active" ? "text-[var(--tc-pos)]" : "text-[var(--tc-muted)]"}`}
          data-testid={`api-key-status-${apiKey.id}`}
        >
          {apiKey.status === "active" ? t("users.apiKeys.active", "active") : t("users.apiKeys.revoked", "revoked")}
        </span>
        {apiKey.status === "active" && (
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
        {error && <li className="py-3 text-sm text-[var(--tc-neg)]">{error}</li>}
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
